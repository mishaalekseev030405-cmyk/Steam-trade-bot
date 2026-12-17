// Короткая выборка для анализа существует независимо от дешёвых строк интерфейса.
import { byId } from './rules.js'
import { bytes, validTime } from './market.js'

export const QUOTA = 60
export const groupKey = (l) => l.name + '\n' + l.key
const cheapest = (a, b) => a.price - b.price || byId(a, b)
function pair(l) {
  return { id: l.id, price: l.price, at: l.at, file: l.file }
}
function competing(a, b) {
  return a && b && b.id !== a.id && a.at === b.at
}
export function attachRival(l, rivals) {
  const rival = rivals.filter((x) => competing(l, x)).sort(cheapest)[0]
  if (rival) l.rival = pair(rival)
  else delete l.rival
}
export async function pages(db, key, values) {
  let batch = [],
    size = 2,
    n = 0
  for (const val of values) {
    const cost = bytes(val) + 1
    if (size + cost > 48000) {
      await db.page(key + '-' + n++, batch)
      batch = []
      size = 2
    }
    batch.push(val)
    size += cost
  }
  if (batch.length) await db.page(key + '-' + n++, batch)
  return { key, n }
}
export async function restore(db, ref) {
  const all = []
  for (let i = 0; i < (ref?.n || 0); i++) {
    const part = await db.page(ref.key + '-' + i)
    if (!part) return null
    all.push(...part)
  }
  return all
}
export function chooseNames(lots, watch, cursor, limit = QUOTA) {
  const names = new Set(lots.map((l) => l.name))
  const priority = watch.filter((n) => names.has(n))
  const other = [...names].filter((n) => !watch.includes(n)).sort()
  const start = other.findIndex((n) => n > cursor)
  const rotated = start < 1 ? other : [...other.slice(start), ...other.slice(0, start)]
  const chosen = rotated.slice(0, Math.max(0, limit - priority.length))
  const keep = new Set([...priority, ...chosen])
  const selected = lots
    .filter((l) => keep.has(l.name))
    .sort((a, b) => Number(watch.includes(b.name)) - Number(watch.includes(a.name)) || cheapest(a, b))
  return { selected, cursor: chosen.at(-1) || cursor }
}
// Любая цена-конкурент должна принадлежать другому ID и тому же снимку.
// Ссылки на временные страницы публикуются только вместе с версией состояния.
export async function collect(db, s, j, list, ids, now) {
  const old = await restore(db, j.pool)
  if (!old) j.row.errors.push('Выборка кандидатов устарела')
  const groups = new Map(),
    prices = new Map(),
    conflicts = new Set()
  const add = (l) => {
    if (!validTime(l.at, now)) return
    const prev = prices.get(l.id)
    if (prev && (prev.price !== l.price || prev.key !== l.key || prev.name !== l.name))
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
  for (const l of list) add(l)
  const minimum = []
  for (const a of groups.values()) {
    const unique = [...new Map(a.map((x) => [x.id, x])).values()]
    const latest = unique.reduce((m, l) => Math.max(m, l.at), 0)
    const active = unique.filter((l) => l.at === latest).sort(cheapest)
    const best = active[0]
    if (!best) continue
    const rival = active.flatMap((x) => (x.rival ? [x, x.rival] : [x]))
    attachRival(best, rival)
    if (conflicts.has(best.id)) best.conflict = true
    if (!best.strict) minimum.push(best)
  }
  for (const l of [...list, ...s.lots]) if (conflicts.has(l.id)) l.conflict = true
  const { selected } = chooseNames(minimum, s.watch, s.historyCursor || '')
  // Один вариант каждого имени получает место прежде вторых разновидностей.
  const first = new Map(),
    rest = []
  for (const l of selected)
    if (first.has(l.name)) rest.push(l)
    else first.set(l.name, l)
  const pool = [...first.values(), ...rest].slice(0, 120)
  j.pool = await pages(db, j.id + '-' + j.step + '-pool', pool)
}
