// Короткая выборка для анализа существует независимо от дешёвых строк интерфейса.
import { byId } from './rules.js'
import { bytes, validTime } from './market.js'

export const QUOTA = 60
export const groupKey = (l) => l.name + '\n' + l.key
const cheapest = (a, b) => a.price - b.price || byId(a, b)
function pair(l) {
  return { id: l.id, price: l.price, at: l.at, file: l.file ?? null, snapshot: l.snapshot ?? null }
}
function competing(a, b) {
  return a && b && b.id !== a.id && a.at === b.at && (a.snapshot ?? null) === (b.snapshot ?? null)
}
export function attachRival(l, rivals) {
  const rival = rivals.filter((x) => competing(l, x)).sort(cheapest)[0]
  if (rival) l.rival = pair(rival)
  else delete l.rival
}
export async function pages(db, key, values, ttl = 600) {
  let batch = [],
    size = 2,
    n = 0
  for (const val of values) {
    const cost = bytes(val) + 1
    if (size + cost > 48000) {
      await db.page(key + '-' + n++, batch, ttl)
      batch = []
      size = 2
    }
    batch.push(val)
    size += cost
  }
  if (batch.length) await db.page(key + '-' + n++, batch, ttl)
  return { key, n }
}
export async function restore(db, ref) {
  const all = []
  for (let i = 0; i < (ref?.n || 0); i += 16) {
    const keys = Array.from({ length: Math.min(16, ref.n - i) }, (_, k) => ref.key + '-' + (i + k))
    const batch = keys.length === 1 ? [await db.page(keys[0])] : await db.readPages(keys)
    for (const part of batch) {
      if (!part) return null
      all.push(...part)
    }
  }
  return all
}
// В KV на каждую часть сохраняются минимумы по вариантам, второй ID
// и все подходящие точные заявки. Метаданные снимка общие для части.
function pack(l) {
  return [
    l.name,
    l.key,
    l.id,
    l.price,
    l.float,
    l.source,
    l.realInstance,
    l.previous,
    l.tradableAt,
    l.rival || null,
    l.conflict || false,
    l.bid ? [l.bid, l.volume, l.bidAt, !!l.strict] : null,
    l.hint ? [l.hint, l.hintVolume, l.hintAt] : null,
    ...(l.offerAsset ? [l.offerAsset] : [])
  ]
}
function unpack(tuple, meta) {
  const [
    name,
    key,
    id,
    price,
    float,
    source,
    realInstance,
    previous,
    tradableAt,
    rival,
    conflict,
    q,
    h,
    offerAsset
  ] = tuple
  const l = {
    ...meta,
    name,
    key,
    id,
    price,
    float,
    source,
    realInstance,
    previous,
    tradableAt,
    phase: '',
    currency: 'RUB'
  }
  if (offerAsset) l.offerAsset = offerAsset
  if (q)
    Object.assign(l, { bid: q[0], volume: q[1], bidAt: q[2], bidKey: key, bidName: name, strict: q[3] })
  if (h) Object.assign(l, { hint: h[0], hintVolume: h[1], hintAt: h[2] })
  if (rival) l.rival = rival
  if (conflict) l.conflict = true
  return l
}
function byGroup(map, l) {
  const key = groupKey(l)
  if (!map.has(key)) map.set(key, [])
  map.get(key).push(l)
}
// При переполнении нельзя игнорировать потерянных конкурентов.
export async function collect(db, j, list, ids, meta, below = []) {
  const groups = new Map(),
    lows = new Map(),
    data = []
  for (const l of list) byGroup(groups, l)
  for (const l of below) {
    const key = groupKey(l),
      prev = lows.get(key)
    if (!prev || cheapest(l, prev) < 0) lows.set(key, l)
  }
  for (const [key, ls] of groups) {
    ls.sort(cheapest)
    const best = ls[0]
    attachRival(best, [ls[1], lows.get(key), best.rival])
    data.push(pack(best))
    for (let i = 1; i < ls.length; i++) {
      const l = ls[i]
      if (l.strict) {
        attachRival(l, [best, lows.get(key)])
        data.push(pack(l))
      } else if (i > 1) data.push([l.id, l.price])
    }
  }
  for (const [k, l] of lows) data.push([k, l.id, l.price])
  // ID за пределами фильтров всё равно может встретиться в соседней части
  // с другой ценой. Храним только цифры без полей продавца и описания.
  if (!j.target) {
    const active = new Set(list.map((l) => l.id))
    for (const l of lows.values()) active.add(l.id)
    const excluded = [...ids.keys()].filter((id) => !active.has(id))
    for (let i = 0; i < excluded.length; i += 1000) data.push(excluded.slice(i, i + 1000).join('.'))
  }
  if (!data.length) return
  const prefix = j.id + '-' + j.step
  j.blocks ??= []
  if ((j.row.pageBytes += bytes(data)) > 8_000_000) throw Error('Лимит памяти очереди')
  const ref = await pages(db, prefix + '-pool', data)
  j.blocks.push({ ref, meta })
}
export async function consolidate(db, s, j, now) {
  const groups = new Map(),
    seen = new Map(),
    conflicts = new Set(),
    low = new Map()
  const r = j.row
  const verify = (id, price, key) => {
    const prior = seen.get(id)
    if (prior && (price !== prior.price || (key && prior.key && key !== prior.key))) conflicts.add(id)
    seen.set(id, { price, key: key || prior?.key })
  }
  const previous = j.target ? null : s.coverage?.below
  if (previous?.schema === 22) {
    const values = await restore(db, previous)
    if (!values) return null
    for (const [key, id, price, file] of values)
      low.set(key, { id, price, file, at: s.coverage.at, snapshot: s.coverage.stamp })
  }
  const names = new Set(),
    excluded = new Set()
  for (const { ref, meta } of j.blocks) {
    const data = await restore(db, ref)
    if (!data) return null
    for (const x of data) {
      if (typeof x === 'string') {
        for (const id of x.split('.')) excluded.add(id)
        continue
      }
      if (x.length === 2) {
        verify(x[0], x[1])
        continue
      }
      if (x.length === 3) {
        const [key, id, price] = x
        verify(id, price, key)
        const old = low.get(key)
        if (
          !old ||
          old.at < meta.at ||
          (old.at === meta.at && (old.snapshot !== meta.snapshot || old.price > price))
        )
          low.set(key, { id, price, ...meta })
        continue
      }
      const l = unpack(x, meta),
        key = groupKey(l)
      names.add(l.name)
      verify(l.id, l.price, key)
      if (l.rival) verify(l.rival.id, l.rival.price, key)
      if (l.conflict) conflicts.add(l.id)
      byGroup(groups, l)
    }
  }
  for (const id of seen.keys()) if (excluded.has(id)) conflicts.add(id)
  r.uniqueNames = names.size
  if (!j.target) {
    const prefix = j.id + '-' + j.step
    s.named = { ...(await pages(db, prefix + '-names', [...names])), at: r.at }
    const current = [...low].filter(([, l]) => l.snapshot === s.coverage.stamp)
    if (current.length) {
      const rows = current.map(([key, l]) => [key, l.id, l.price, l.file])
      if (bytes(rows) > 3000000) throw Error('Лимит памяти очереди')
      s.coverage.below = { ...(await pages(db, prefix + '-low', rows)), schema: 22 }
    }
  }
  const retained = new Map()
  for (const l of s.lots) {
    if (conflicts.has(l.id)) l.conflict = true
    if (j.target || !l.series || !validTime(l.at, now)) continue
    const key = groupKey(l)
    if (!competing(l, low.get(key)) && !groups.get(key)?.some((x) => competing(l, x))) continue
    retained.set(l.id, l)
    if (!seen.has(l.id)) byGroup(groups, l)
  }
  const out = []
  for (const [key, all] of groups) {
    const latest = all.reduce((a, b) => (a.at > b.at ? a : b))
    const active = [
      ...new Map(
        all.filter((l) => l.at === latest.at && l.snapshot === latest.snapshot).map((l) => [l.id, l])
      ).values()
    ].sort(cheapest)
    const rivals = active.flatMap((x) => (x.rival ? [x, x.rival] : [x]))
    if (low.has(key)) rivals.push(low.get(key))
    const two = rivals
      .filter((x) => !conflicts.has(x.id) && x.snapshot === latest.snapshot && x.at === latest.at)
      .sort(cheapest)
    const top = two.length ? [two[0], two.find((x) => x.id !== two[0].id)] : []
    for (const l of active) {
      if (conflicts.has(l.id)) l.conflict = true
      if (l !== active[0] && !l.strict && !retained.has(l.id)) continue
      attachRival(l, top)
      if (retained.has(l.id)) attachRival(retained.get(l.id), top)
      if ((l.strict || l === active[0]) && !l.conflict) out.push(l)
    }
  }
  r.conflicts = conflicts.size
  return out
}
export function cacheValid(info, code, name, t) {
  if (
    !info ||
    info.version !== 2 ||
    info.currency !== 'RUB' ||
    info.code !== code ||
    info.name !== name ||
    !Number.isSafeInteger(info.sales) ||
    info.sales < 0 ||
    !validTime(info.statsAt, t, 10800000) ||
    !validTime(info.saved, t, 3600000) ||
    info.statsAt > info.saved
  )
    return false
  const h = info.series
  if (!h) return h === null && info.inspected === true && validTime(info.saved, t, 300000)
  const positive = (x) => Number.isSafeInteger(x) && x > 0
  return (
    h.schema === 2 &&
    h.id === code &&
    h.name === name &&
    h.currency === 'RUB' &&
    h.sales === info.sales &&
    h.at === info.statsAt &&
    validTime(h.calculatedAt, info.saved, 3600000) &&
    h.calculatedAt >= h.at &&
    validTime(h.calculatedAt, t, 3600000) &&
    positive(h.n) &&
    h.n <= 6000 &&
    positive(h.days) &&
    h.days <= Math.min(8, h.n) &&
    Number.isSafeInteger(h.n24) &&
    h.n24 >= 0 &&
    h.n24 <= h.n &&
    positive(h.median7) &&
    (h.n24 ? positive(h.median24) : h.median24 === null) &&
    positive(h.latest) &&
    h.latest <= h.at &&
    positive(h.oldest) &&
    h.oldest <= h.latest &&
    typeof h.partial === 'boolean'
  )
}
function lane(g, watch, guide, t) {
  if (watch.has(g.name)) return 'watch'
  const previous = guide.get(g.name)
  if (
    g.lots.some(
      (l) =>
        l.strict ||
        (l.previous && l.price <= l.previous * 0.95) ||
        (previous &&
          ((previous[2] === l.id && l.price <= previous[3] * 0.95) || previous[1] > l.price)) ||
        (validTime(l.hintAt, t) && l.hint > l.price)
    )
  )
    return 'priority'
  return 'regular'
}
// Курсор передвигает только фактическая попытка. В каждой тройке первое
// место получает обычное имя. Пустые полосы отдают места остальным.
export function chooseNames(groups, s, guide, t, limit = QUOTA) {
  const watch = new Set(s.watch),
    queues = { watch: [], priority: [], regular: [] }
  for (const g of groups) {
    g.lane = lane(g, watch, guide, t)
    queues[g.lane].push(g)
  }
  for (const key of Object.keys(queues)) {
    const a = queues[key].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    const start = a.findIndex((g) => g.name > (s.cursors?.[key] || ''))
    if (start > 0) queues[key] = [...a.slice(start), ...a.slice(0, start)]
  }
  const next = { watch: 0, priority: 0, regular: 0 },
    out = []
  for (let i = 0; i < limit; i++) {
    const order =
      i % 3 === 0
        ? ['regular', 'watch', 'priority']
        : i % 3 === 1
          ? ['watch', 'priority', 'regular']
          : ['priority', 'watch', 'regular']
    const key = order.find((k) => next[k] < queues[k].length)
    if (!key) break
    out.push(queues[key][next[key]++])
  }
  return out
}
