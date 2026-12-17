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
const rank = (l) => l.rank || 0
// Резервируем как минимум треть бюджета для очереди без приоритета. Курсор
// сдвигают только названия из очереди, даже если прайс поменял порядок.
export function chooseNames(lots, watch, cursor, limit = QUOTA) {
  const best = new Map()
  for (const l of lots) {
    const was = best.get(l.name)
    if (!was || cheapest(l, was) < 0) best.set(l.name, l)
  }
  const known = new Set(watch.filter((n) => best.has(n)))
  const high = [...best.values()]
    .filter((l) => !known.has(l.name) && rank(l) > 0)
    .sort((a, b) => rank(b) - rank(a) || byId(a, b))
  const reserve = Math.ceil(limit / 3)
  for (const l of high.slice(0, Math.max(0, limit - known.size - reserve))) known.add(l.name)
  const other = [...best.keys()].filter((n) => !known.has(n)).sort()
  const start = other.findIndex((n) => n > cursor)
  const rotated = start < 1 ? other : [...other.slice(start), ...other.slice(0, start)]
  const fresh = rotated.filter((n) => !best.get(n).warm)
  const room = Math.max(0, limit - known.size)
  const chosen = [...new Set([...fresh.slice(0, Math.min(reserve, room)), ...rotated])].slice(0, room)
  const names = [...known, ...chosen]
  const order = new Map(names.map((n, i) => [n, i]))
  const selected = lots
    .filter((l) => order.has(l.name))
    .sort((a, b) => order.get(a.name) - order.get(b.name) || cheapest(a, b))
  return { selected, cursor: chosen.at(-1) || cursor }
}
export async function remember(db, s, j, now) {
  if (!j.learned?.length) return
  const merge = new Map()
  for (const entry of [...((await restore(db, s.guide)) || []), ...j.learned]) {
    if (validTime(entry[2], now, 3600000) && validTime(entry[3], now, 10800000)) {
      merge.delete(entry[0])
      merge.set(entry[0], entry)
    }
  }
  s.guide = await pages(db, j.id + '-' + j.step + '-guide', [...merge.values()].slice(-360), 3600)
}
export function learn(j, info, l) {
  const h = info.series
  let base = 0
  if (h && h.days >= 3 && h.n >= 10) base = h.n24 >= 3 ? Math.min(h.median7, h.median24) : h.median7
  // Только подсказка для очереди. Решение всегда заново проверяет полную сводку.
  j.learned ??= []
  const item = [info.name, base, info.saved, info.statsAt, l.id, l.price]
  j.learnedBytes = (j.learnedBytes || 0) + bytes(item) + 1
  if (j.learnedBytes < 10500) j.learned.push(item)
}
function priority(l, h, now) {
  l.rank = 0
  l.warm = !!h && validTime(h[2], now, 3600000) && validTime(h[3], now, 10800000)
  const before = l.warm && l.id === h[4] ? h[5] : l.previous
  if (l.warm && h[1] > l.price) l.rank = 3000000 + Math.min(999999, Math.floor((h[1] * 10000) / l.price))
  else if (before && before > l.price && before - l.price >= Math.ceil(before / 20)) {
    l.rank = 2000000 + Math.floor((100000 * (before - l.price)) / before)
  } else if (!l.warm && l.hint && validTime(l.hintAt, now)) {
    // Ориентир используется только в порядке запросов.
    l.rank = Math.min(999999, Math.floor((l.hint * 10000) / l.price))
  }
  if (l.rival && l.rival.price <= l.price) l.rank = 0
}
export async function collect(db, s, j, list, ids, now, below = []) {
  const old = await restore(db, j.pool)
  if (!old) j.row.errors.push('Выборка кандидатов устарела')
  const prefix = j.id + '-' + j.step
  const names = new Set((await restore(db, j.names)) || [])
  for (const l of list) names.add(l.name)
  j.row.uniqueNames = names.size
  j.names = await pages(db, prefix + '-names', [...names])
  const guide = new Map(((await restore(db, s.guide)) || []).map((h) => [h[0], h]))
  const groups = new Map(),
    prices = new Map(),
    conflicts = new Set()
  const add = (l) => {
    if (!validTime(l.at, now)) return
    const prev = prices.get(l.id)
    if (prev && (prev.price !== l.price || prev.key !== l.key || prev.name !== l.name || prev.conflict))
      conflicts.add(l.id)
    prices.set(l.id, l)
    const key = groupKey(l)
    let a = groups.get(key)
    if (!a) {
      a = []
      groups.set(key, a)
    }
    a.push(l)
  }
  for (const l of old || []) {
    if (ids.has(l.id) && Number(ids.get(l.id)) !== l.price) conflicts.add(l.id)
    if (l.rival && ids.has(l.rival.id) && Number(ids.get(l.rival.id)) !== l.rival.price) delete l.rival
    add(l)
  }
  const low = new Map((await restore(db, j.target ? null : s.coverage?.below)) || [])
  for (const l of below) {
    const key = groupKey(l),
      prev = low.get(key)
    if (!prev || prev.snapshot !== l.snapshot || prev.at !== l.at || prev.price > l.price)
      low.set(key, pair(l))
  }
  if (below.length && !j.target)
    s.coverage.below = await pages(db, prefix + '-below', [...low.entries()].slice(-7000))
  for (const l of list) add(l)
  // Две ручные проверки могут прочитать разные части того же снимка.
  // Обновляем и уже показанные карточки до обращения к истории.
  const retained = new Map()
  if (!j.target)
    for (const l of s.lots) {
      const key = groupKey(l)
      if (!competing(l, low.get(key)) && !groups.get(key)?.some((x) => competing(l, x))) continue
      if (!prices.has(l.id)) add(l)
      if (l.series) retained.set(l.id, l)
    }
  const minimum = []
  for (const [key, a] of groups) {
    const unique = [...new Map(a.map((x) => [x.id, x])).values()]
    const latest = unique.reduce((m, l) => Math.max(m, l.at), 0)
    const active = unique.filter((l) => l.at === latest).sort(cheapest)
    const best = active[0]
    if (!best) continue
    const rivals = active.flatMap((x) => (x.rival ? [x, x.rival] : [x]))
    if (low.has(key)) rivals.push(low.get(key))
    attachRival(best, rivals)
    for (const l of active) {
      const cached = retained.get(l.id)
      if (cached && cached !== best) attachRival(cached, rivals)
    }
    if (conflicts.has(best.id)) best.conflict = true
    if (!best.strict) {
      priority(best, guide.get(best.name), now)
      minimum.push(best)
    }
  }
  for (const l of [...list, ...s.lots]) if (conflicts.has(l.id)) l.conflict = true
  const { selected } = chooseNames(minimum, s.watch, s.historyCursor || '', 140)
  const first = new Map(),
    rest = []
  for (const l of selected)
    if (first.has(l.name)) rest.push(l)
    else first.set(l.name, l)
  const pool = [...first.values(), ...rest].slice(0, 180)
  j.pool = await pages(db, prefix + '-pool', pool)
}
