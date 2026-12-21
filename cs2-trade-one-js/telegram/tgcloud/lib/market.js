import { estimate } from './estimate.js'
import { classify, wearMatches, parseAmount, evaluate, order, byId } from './rules.js'
export const manifest = 'full-export/RUB'
export const orders = 'v2/prices/orders/RUB'
export const catalog = 'v2/full-history/all'
export const MAX_BYTES = 30000000
export const FRESH = 300000
export const validTime = (t, now, ttl = FRESH) =>
  Number.isSafeInteger(t) && t > 0 && t <= now && now - t <= ttl
export function bytes(value) {
  let n = 0
  for (const c of JSON.stringify(value)) {
    const x = c.codePointAt(0)
    n += x < 128 ? 1 : x < 2048 ? 2 : x <= 65535 ? 3 : 4
  }
  return n
}
export function check(ok, why = 'Неверный формат Market.CSGO') {
  if (!ok) throw Error(why)
}
function digits(id) {
  check((typeof id === 'string' || Number.isSafeInteger(id)) && /^\d{1,24}$/.test(id))
  return String(id)
}
export function timestamp(t) {
  check(Number.isSafeInteger(t) && t > 0 && Number.isSafeInteger(t * 1000) && t < 8640000000000)
  return t * 1000
}
function rub(data) {
  check(
    data?.success === true &&
      data.currency === 'RUB' &&
      (data.appid == null || String(data.appid) === '730')
  )
}
export function pathFor(path) {
  if (
    typeof path !== 'string' ||
    (![manifest, orders, catalog].includes(path) &&
      !/^(?:full-export\/\d{12,18}|v2\/full-history\/\d{1,15})$/.test(path))
  )
    throw Error('Адрес отклонён')
  return 'https://market.csgo.com/api/' + path + '.json'
}
export async function read(fetcher, path, now = () => Date.now()) {
  const url = pathFor(path),
    start = now()
  let r
  try {
    r = await fetcher(url, { method: 'GET', redirect: 'error' })
  } catch (e) {
    throw Object.assign(Error(e?.name === 'TimeoutError' ? 'Тайм-аут' : 'Нет соединения'), {
      temporary: true
    })
  }
  check(!r.redirected && r.url === url, 'Адрес ответа отклонён')
  if (!r.ok) {
    const err = Error('HTTP ' + r.status)
    err.temporary = r.status >= 500 || r.status === 408
    err.http = r.status
    if (r.status === 429 || r.status === 503) {
      const h = r.headers?.get?.('retry-after')
      const seconds = h && /^\d+$/.test(h) ? Number(h) : Math.ceil((Date.parse(h) - now()) / 1000)
      if (r.status === 429 || seconds > 0)
        err.retry = Number.isSafeInteger(seconds) && seconds > 0 ? Math.min(seconds, 31536000) : 300
    }
    throw err
  }
  check(!(Number(r.headers?.get?.('content-length')) > MAX_BYTES), 'Превышен размер ответа')
  let data
  try {
    data = await r.json()
  } catch {
    throw Error('Повреждён JSON')
  }
  if (now() - start > 20000) throw Object.assign(Error('Тайм-аут чтения'), { temporary: true })
  return data
}
export function sales(data, id) {
  const count = data?.data?.sales7d?.RUB
  check(digits(data?.data?.id) === digits(id) && Number.isSafeInteger(count) && count >= 0)
  return { statsAt: timestamp(data.time), sales: count }
}
export function snapshotKey(m) {
  return JSON.stringify([
    m.time,
    m.version ?? null,
    m.revision ?? null,
    m.format ?? null,
    [...m.items].sort()
  ])
}
export function inspectIndex(m) {
  rub(m)
  for (const field of [m.version, m.revision])
    if (field != null)
      check(Number.isSafeInteger(field) || (typeof field === 'string' && field.length <= 100))
  check(
    Array.isArray(m.format) &&
      m.format.length <= 64 &&
      m.format.every((v) => typeof v === 'string' && v.length <= 50)
  )
  check(new Set(m.format).size === m.format.length)
  for (const field of ['id', 'price', 'market_hash_name', 'classid', 'instanceid'])
    check(m.format.includes(field))
  check(
    Array.isArray(m.items) &&
      m.items.length > 0 &&
      m.items.length <= 512 &&
      new Set(m.items).size === m.items.length
  )
  check(m.items.every((v) => typeof v === 'string' && /^\d{12,18}\.json$/.test(v)))
  return timestamp(m.time)
}
function variant(name, data) {
  const flag = (raw, expected) =>
    raw == null || (expected ? [true, 1, '1'] : [false, 0, '0']).includes(raw)
  return (
    flag(data.stattrak, name.includes('StatTrak™')) &&
    flag(data.souvenir, name.startsWith('Souvenir ')) &&
    flag(data.premium, false) &&
    flag(data.ambiguous, false)
  )
}
export function select(rows, m, part, s, now) {
  check(Array.isArray(rows))
  const at = timestamp(m.time)
  const fields = Object.fromEntries(m.format.map((key, i) => [key, i]))
  const watch = s.scope === 'watch' ? new Set(s.watch) : null
  const ids = new Map(),
    lots = [],
    below = [],
    reasons = {}
  const skip = (k) => {
    reasons[k] = (reasons[k] || 0) + 1
  }
  for (const row of rows) {
    if (!Array.isArray(row)) continue
    try {
      const id = digits(row[fields.id])
      ids.set(id, ids.has(id) ? null : row[fields.price])
    } catch {}
  }
  for (const row of rows) {
    try {
      check(Array.isArray(row))
      const id = digits(row[fields.id])
      if (ids.get(id) === null) {
        skip('Повтор ID')
        continue
      }
      const name = row[fields.market_hash_name]
      const price = Number(digits(row[fields.price]))
      check(
        /^[1-9]/.test(id) &&
          Number.isSafeInteger(price) &&
          price > 0 &&
          typeof name === 'string' &&
          name.length <= 200
      )
      if (!validTime(at, now)) {
        skip('Устаревший снимок')
        continue
      }
      if ((row[fields.currency] ?? 'RUB') !== 'RUB' || String(row[fields.appid] ?? 730) !== '730') {
        skip('Игра или валюта')
        continue
      }
      if (watch && !watch.has(name)) {
        skip('Вне списка')
        continue
      }
      if (price > s.f.max || price + s.f.buyCost > s.f.limit) {
        skip('Цена или бюджет')
        continue
      }
      const type = classify(name)
      if (!type || (s.type !== 'all' && s.type !== type)) {
        skip('Тип или особый вариант')
        continue
      }
      const cl = digits(row[fields.classid]),
        ins = digits(row[fields.instanceid]),
        real = row[fields.real_instance]
      const phase = row[fields.phase] ?? '',
        float = row[fields.float] ?? null
      if (
        !variant(name, {
          stattrak: row[fields.stattrak],
          souvenir: row[fields.souvenir],
          premium: row[fields.premium],
          ambiguous: row[fields.ambiguous]
        }) ||
        cl === '0' ||
        phase !== '' ||
        (real != null && digits(real) !== ins) ||
        !wearMatches({ name, float }) ||
        String(float).length > 32
      ) {
        skip('Износ, фаза или экземпляр')
        continue
      }
      const lock = row[fields.tradable_after]
      const tradableAt = lock == null ? null : timestamp(Number(lock))
      if (tradableAt > now) {
        skip('Запрет перепродажи')
        continue
      }
      const source = row[fields.source] ?? null
      if (fields.source != null && !['STEAM', 'ALFASKIN'].includes(source)) {
        skip('Неизвестный источник')
        continue
      }
      const previous = row[fields.old_price]
      const low = price < s.f.min
      if (low) skip('Цена или бюджет')
      const target = low ? below : lots
      const rawAsset = row[fields.asset]
      const offerAsset =
        ['STEAM', 'ALFASKIN'].includes(source) &&
        (typeof rawAsset === 'string' || Number.isSafeInteger(rawAsset)) &&
        /^[1-9]\d{0,23}$/.test(String(rawAsset))
          ? String(rawAsset)
          : null
      target.push({
        ...(offerAsset ? { offerAsset } : {}),
        source,
        previous: Number.isSafeInteger(previous) && previous > 0 ? previous : null,
        id,
        name,
        price,
        currency: 'RUB',
        key: cl + '_' + ins,
        realInstance: real == null ? null : ins,
        phase: '',
        float,
        part,
        at,
        tradableAt
      })
    } catch {
      skip('Повреждённая строка')
    }
  }
  return {
    lots,
    below,
    ids,
    reasons,
    bad: (reasons['Повреждённая строка'] || 0) + (reasons['Повтор ID'] || 0)
  }
}
// В реальном orders/RUB поле price относится к имени. Эти сведения существуют
// только для справки. Точный расчёт допускает отдельную однозначную пару class_instance.
export function match(lots, data, now) {
  rub(data)
  const bidAt = timestamp(data.time)
  check(validTime(bidAt, now), 'Заявки устарели')
  check(data.items && typeof data.items === 'object')
  const byKey = new Map(),
    byName = new Map(),
    ambiguous = new Set()
  let active = 0,
    invalid = 0
  for (const [idx, v] of Object.entries(data.items)) {
    try {
      const name = v?.market_hash_name
      check(
        typeof name === 'string' &&
          name.length > 0 &&
          name.length <= 200 &&
          variant(name, v) &&
          !v.phase &&
          (v.currency ?? 'RUB') === 'RUB' &&
          String(v.appid ?? 730) === '730'
      )
      const volume = Number(digits(v.volume))
      check(Number.isSafeInteger(volume) && volume > 0)
      const bid = parseAmount(v.buy_order ?? v.price)
      check(bid > 0)
      if (v.buy_order == null) {
        active++
        if (!byName.has(name) || byName.get(name).hint < bid)
          byName.set(name, { hint: bid, hintAt: bidAt, hintVolume: volume })
        continue
      }
      let key = idx
      if (v.classid != null || v.instanceid != null) {
        key = digits(v.classid) + '_' + digits(v.instanceid)
        check(!/^\d+_\d+$/.test(idx) || idx === key)
      }
      check(/^[1-9]\d*_\d+$/.test(key))
      if (v.real_instance != null) check(digits(v.real_instance) === key.split('_')[1])
      if (byKey.has(key)) ambiguous.add(key)
      byKey.set(key, { bid, bidKey: key, bidName: name, bidAt, volume })
      active++
    } catch {
      invalid++
    }
  }
  for (const key of ambiguous) byKey.delete(key)
  for (const l of lots) {
    const q = byKey.get(l.key)
    if (q && q.bidName === l.name) Object.assign(l, q)
    else if (byName.has(l.name)) Object.assign(l, byName.get(l.name))
  }
  return { active, invalid, exact: byKey.size, bidAt, byName: byName.size }
}
export function fresh(l, s, now) {
  const type = classify(l.name)
  return (
    validTime(l.at, now) &&
    l.price >= s.f.min &&
    l.price <= s.f.max &&
    l.price + s.f.buyCost <= s.f.limit &&
    type &&
    (s.type === 'all' || type === s.type) &&
    (s.scope === 'all' || s.watch.includes(l.name))
  )
}
export function detail(l, s, now) {
  if (!fresh(l, s, now)) return null
  const copy = { ...l }
  if (!validTime(copy.bidAt, now)) delete copy.bid
  if (!validTime(copy.hintAt, now)) delete copy.hint
  if (!validTime(copy.statsAt, now, 10800000)) delete copy.sales
  if (copy.conflict)
    return { ...copy, ok: false, reason: 'Один ID с разными ценами. Нужна перепроверка.' }
  let reason
  if (!copy.bid)
    reason = l.bid
      ? 'Заявка устарела'
      : copy.hint
        ? 'Только заявка по имени. Класс и экземпляр не подтверждены'
        : 'Нет точной заявки покупателя'
  else {
    const pre = evaluate(copy, s.f, now, true)
    if (!pre.ok) reason = pre.reason
    else if (copy.sales == null) reason = l.statsAt ? 'Статистика устарела' : 'Нет статистики за неделю'
    else {
      const exact = evaluate(copy, s.f, now)
      if (exact.ok) return { ...copy, ...exact }
      reason = exact.reason
    }
  }
  if (!copy.series) return { ...copy, ok: false, reason: reason + '. Нет пригодной истории продаж' }
  const otherAsk =
    copy.rival &&
    copy.rival.id !== copy.id &&
    copy.rival.at === copy.at &&
    (copy.rival.snapshot ?? null) === (copy.snapshot ?? null)
      ? copy.rival.price
      : null
  const scenario = estimate(copy, copy.series, s.f, now, { otherAsk })
  if (!scenario.eligible) {
    if (scenario.gross) {
      const byRate = Number((BigInt(scenario.cost) * BigInt(s.f.roi) + 9999n) / 10000n)
      scenario.shortfall = Math.max(s.f.profit, byRate) - scenario.diff
    }
    return { ...copy, ok: false, scenario, reason: reason + '. ' + scenario.reason }
  }
  for (const key of ['bid', 'volume', 'bidAt', 'bidKey', 'bidName', 'profit', 'ok']) delete copy[key]
  return { ...copy, kind: 'history', scenario }
}
export const historyOrder = (a, b) =>
  b.scenario.diff - a.scenario.diff || b.sales - a.sales || byId(a, b)
export function views(s, now) {
  const found = [],
    raw = [],
    estimates = []
  const hidden = new Map(s.hidden || [])
  for (const l of s.lots) {
    if (s.request?.id === l.id) continue
    if (hidden.has(l.id) && l.price >= hidden.get(l.id)) continue
    const q = detail(l, s, now)
    if (q) (q.ok ? found : q.kind === 'history' ? estimates : raw).push(q)
  }
  const seen = new Set()
  const history = estimates.sort(historyOrder).filter((l) => {
    const key = l.name + '\n' + l.key
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const near = [],
    names = new Set()
  const byGap = raw
    .filter((l) => l.scenario?.shortfall > 0)
    .sort((a, b) => a.scenario.shortfall - b.scenario.shortfall || byId(a, b))
  for (const l of byGap) {
    if (names.has(l.name)) continue
    l.near = true
    near.push(l)
    names.add(l.name)
    if (near.length === 3) break
  }
  const rest = raw.filter((l) => !near.includes(l)).sort((a, b) => a.price - b.price || byId(a, b))
  return { found: found.sort(order), history, raw: [...near, ...rest] }
}
export function save(s, lots, now, pinned = '') {
  const byId = new Map(s.lots.map((l) => [l.id, l]))
  for (const l of lots) byId.set(l.id, l)
  const { found, history, raw } = views({ ...s, hidden: [], lots: [...byId.values()] }, now)
  function retained(list, limit) {
    const best = list.slice(0, limit)
    const target = pinned && list.find((l) => l.id === pinned)
    if (target && !best.includes(target)) best[limit - 1] = target
    return best
  }
  const best = [...retained(found, 40), ...retained(history, 25), ...retained(raw, 30)]
  s.lots = best.map((l) => byId.get(l.id))
}
export function pageUrl(name) {
  if (!classify(name) || /[\\/?#\\]/.test(name) || /[\ud800-\udfff]/.test(name)) return null
  return (
    'https://market.csgo.com/ru/' +
    encodeURIComponent(name).replaceAll('(', '%28').replaceAll(')', '%29')
  )
}
