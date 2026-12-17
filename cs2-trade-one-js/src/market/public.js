import { parseAmount } from '../core/rules.js'

const origin = 'https://market.csgo.com/api/'
export function urlFor(path) {
  if (
    typeof path !== 'string' ||
    !/^(?:v2\/(?:full-history\/(?:all|\d{1,15})|prices\/class_instance\/RUB)|full-export\/(?:RUB|\d{12,18}))$/.test(
      path
    )
  )
    throw Error('Адрес запрещён')
  return origin + path + '.json'
}
export function reader({ fetcher, clock, wait }) {
  const cache = new Map()
  let next = 0,
    tail = Promise.resolve()
  async function load(path, ttl, force) {
    const url = urlFor(path)
    const old = cache.get(path)
    if (!force && old?.until > clock()) return old.data
    cache.delete(path)
    for (let i = 0; i < 2; i++) {
      const gap = next - clock()
      if (gap > 5000) throw Error('HTTP 429 • ожидание Retry-After')
      if (gap > 0) await wait(gap)
      next = clock() + 260
      let res
      try {
        res = await fetcher(url, {
          method: 'GET',
          redirect: 'error',
          credentials: 'omit',
          signal: AbortSignal.timeout(25000)
        })
        if (res.ok) {
          if (res.redirected || (res.url && res.url !== url)) throw Error('redirect')
          const data = await res.json()
          if (ttl) {
            if (cache.size >= 64) cache.delete(cache.keys().next().value)
            cache.set(path, { data, until: clock() + ttl })
          }
          return data
        }
      } catch (e) {
        if (e instanceof SyntaxError) throw Error('Повреждён JSON')
        if (!i) {
          next = clock() + 800
          continue
        }
        throw Error(
          ['TimeoutError', 'AbortError'].includes(e.name)
            ? 'Истекло время ожидания'
            : 'Нет связи с Market.CSGO'
        )
      }
      await res.body?.cancel()
      if (res.status === 429) {
        const h = res.headers.get('retry-after')
        const delay = h && /^\d+$/.test(h) ? Number(h) * 1000 : Date.parse(h) - clock() || 1500
        next = Math.max(next, clock() + delay)
      } else if (res.status >= 500) next = clock() + 800
      else throw Error('HTTP ' + res.status)
      if (i) throw Error('HTTP ' + res.status)
    }
  }
  // Одна последовательная очередь, включая обновления по кнопке.
  return (path, ttl = 0, force = false) => {
    const task = tail.then(() => load(path, ttl, force))
    tail = task.catch(() => {})
    return task
  }
}
function requireValue(ok) {
  if (!ok) throw Error('Неверный формат Market.CSGO')
}
function digits(id) {
  requireValue((typeof id === 'string' || Number.isSafeInteger(id)) && /^\d{1,24}$/.test(id))
  return String(id)
}
function timestamp(t) {
  requireValue(Number.isSafeInteger(t) && t > 0 && Number.isSafeInteger(t * 1000))
  return t * 1000
}
function rub(data) {
  requireValue(data?.success === true && data.currency === 'RUB')
}
function parseLot(row, name) {
  const price = Number(digits(row.price))
  requireValue(
    Number.isSafeInteger(price) &&
      price > 0 &&
      typeof name === 'string' &&
      name.length > 0 &&
      name.length <= 200
  )
  return {
    id: digits(row.id),
    price,
    name,
    currency: 'RUB',
    key: digits(row.class) + '_' + digits(row.instance),
    float: row.float ?? row.extra?.float ?? null,
    realInstance: row.real_instance == null ? null : digits(row.real_instance),
    phase: row.phase || row.extra?.phase || '',
    tradableAt: null
  }
}
// Только декодер. Запрос с ключом не реализован.
export function parseSearch(data) {
  rub(data)
  return Object.entries(data.data).flatMap(([name, items]) => items.map((row) => parseLot(row, name)))
}
function sales(data, id) {
  const count = data?.data?.sales7d?.RUB
  requireValue(digits(data?.data?.id) === digits(id) && Number.isSafeInteger(count) && count >= 0)
  return { statsAt: timestamp(data.time), sales: count }
}
function parseQuotes(data, wanted, issues) {
  rub(data)
  const bidAt = timestamp(data.time),
    result = new Map()
  requireValue(data.items && typeof data.items === 'object' && !Array.isArray(data.items))
  for (const key in data.items) {
    const row = data.items[key],
      name = row?.market_hash_name
    if (!wanted.has(name)) continue
    try {
      requireValue(/^\d+_\d+$/.test(key))
      const bid = row.buy_order == null ? 0 : parseAmount(row.buy_order)
      result.set(key, {
        name,
        key,
        bidName: name,
        bidKey: key,
        bid,
        bidAt,
        currency: 'RUB',
        phase: row.phase || ''
      })
    } catch {
      issues.push('Некорректная заявка')
    }
  }
  return result
}
function parsePart(rows, index, wanted, part, issues) {
  requireValue(Array.isArray(rows))
  const at = timestamp(index.time)
  const col = (k) => index.format.indexOf(k)
  for (const k of ['price', 'id', 'classid', 'instanceid', 'market_hash_name']) requireValue(col(k) >= 0)
  const out = []
  for (const row of rows) {
    if (!Array.isArray(row)) {
      issues.push('Повреждённая строка')
      continue
    }
    const name = row[col('market_hash_name')]
    if (!wanted.has(name)) continue
    try {
      const data = {
        id: row[col('id')],
        price: row[col('price')],
        class: row[col('classid')],
        instance: row[col('instanceid')],
        float: row[col('float')],
        real_instance: row[col('real_instance')],
        phase: row[col('phase')]
      }
      out.push({ ...parseLot(data, name), part, at })
    } catch {
      issues.push('Повреждённый лот')
    }
  }
  return out
}
export function market(read) {
  async function index() {
    const data = await read('v2/full-history/all', 3600000)
    requireValue(data.history && typeof data.history === 'object' && !Array.isArray(data.history))
    return data.history
  }
  return {
    async catalog() {
      return Object.keys(await index()).filter((n) => n.length <= 200)
    },
    async read(list, { force = false, part = 0, onlyBid = false, canContinue = () => true }) {
      const issues = [],
        analytics = [],
        lots = [],
        wanted = new Set(list)
      let history = {},
        bids = new Map(),
        rows = [],
        parts = 0,
        updated = 0,
        received = 0
      function guard() {
        if (!canContinue()) throw Error('Чтение отменено')
      }
      guard()
      if (!onlyBid)
        try {
          history = await index()
        } catch (e) {
          issues.push('Каталог • ' + e.message)
        }
      guard()
      try {
        const data = await read('v2/prices/class_instance/RUB', 120000, force)
        bids = parseQuotes(data, wanted, issues)
        updated = timestamp(data.time)
        received++
      } catch (e) {
        issues.push('Заявки • ' + e.message)
      }
      guard()
      if (!onlyBid)
        try {
          const manifest = await read('full-export/RUB', 60000, force)
          rub(manifest)
          requireValue(
            Array.isArray(manifest.items) && manifest.items.length && Array.isArray(manifest.format)
          )
          parts = manifest.items.length
          part = part % parts
          guard()
          const file = manifest.items[part]
          requireValue(typeof file === 'string' && /^\d{12,18}\.json$/.test(file))
          rows = parsePart(
            await read('full-export/' + file.slice(0, -5), 60000, force),
            manifest,
            wanted,
            part,
            issues
          )
          updated = updated ? Math.min(updated, timestamp(manifest.time)) : timestamp(manifest.time)
          received++
          if (parts > 1) issues.push('Доступна часть выгрузки ' + (part + 1) + ' из ' + parts)
        } catch (e) {
          issues.push('Нет доступа к конкретным лотам', 'Выгрузка • ' + e.message)
        }
      const quotes = [...bids.values()]
      for (const name of wanted) {
        guard()
        let stats = {}
        if (!onlyBid)
          try {
            requireValue(Object.hasOwn(history, name))
            const id = digits(history[name])
            stats = sales(await read('v2/full-history/' + id, 3600000, force), id)
            received++
          } catch (e) {
            issues.push('История • ' + e.message)
          }
        const offers = rows.filter((l) => l.name === name)
        const matching = quotes.filter((q) => q.name === name)
        analytics.push({
          name,
          ...stats,
          bid: matching.reduce((n, q) => Math.max(n, q.bid), 0),
          bidAt: matching[0]?.bidAt,
          count: offers.length,
          lowest: offers.length ? offers.reduce((n, q) => Math.min(n, q.price), Infinity) : null
        })
        for (const row of offers) {
          const q = bids.get(row.key)
          lots.push({ ...q, ...row, ...stats, phase: q?.phase || row.phase })
        }
      }
      if (!received) throw Error(issues[0] || 'Нет данных Market.CSGO')
      return {
        lots,
        quotes,
        issues,
        analytics,
        updated,
        parts,
        part,
        checked: analytics.filter((a) => a.sales != null || a.count || a.bidAt).length
      }
    }
  }
}
