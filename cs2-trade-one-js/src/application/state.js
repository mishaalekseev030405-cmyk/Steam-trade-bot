import { start, defaults, classify, wallet, evaluate, sale, order } from '../core/rules.js'
import { names } from '../market/demo.js'

export const clone = (x) => JSON.parse(JSON.stringify(x))
export function memory(seed) {
  let current = clone(seed)
  return {
    label: 'Память • до перезагрузки',
    get: () => clone(current),
    change(fn) {
      const draft = clone(current)
      const result = fn(draft)
      current = clone(draft)
      return result
    }
  }
}
export function book(live = false) {
  return {
    cash: start,
    positions: [],
    purchased: [],
    pending: null,
    settings: { ...defaults },
    version: 1,
    scope: 'watch',
    watch: live
      ? [
          'Prisma Case',
          'Clutch Case',
          'Sawed-Off | Snake Camo (Field-Tested)',
          'P250 | Muertos (Field-Tested)'
        ]
      : names.slice(0, 30),
    frame: 0,
    cursor: 0,
    part: 0,
    last: null,
    lastOK: null,
    feed: [],
    lows: {},
    hidden: [],
    history: [],
    findings: [],
    analytics: [],
    auto: false,
    filter: 'all',
    sort: 'profit',
    period: 0
  }
}
export const initial = () => ({
  schema: 1,
  source: 'demo',
  rev: 0,
  epoch: 0,
  seen: {},
  job: null,
  stack: [{ name: 'home' }],
  demo: book(),
  market: book(true)
})
export const current = (d) => d[d.source]
export const top = (d) => d.stack.at(-1)
export function push(d, name, arg = '') {
  d.stack.push({ name, arg, page: 0 })
}
export function home(d, name) {
  d.stack = [{ name: 'home' }]
  if (name && name !== 'home') push(d, name)
}
export function reject(b, time, note, item = {}) {
  b.history.push({ time, type: 'reject', id: item.id, name: item.name, note })
  return note
}
export function expire(d, time) {
  const b = current(d)
  if (!b.pending || time < b.pending.until) return ''
  b.pending = null
  if (top(d).name === 'confirm') d.stack.pop()
  d.rev++
  return reject(b, time, 'Истекло время подтверждения')
}
export function canBuy(b, q) {
  if (b.purchased.includes(q.id)) return 'Этот лот уже покупали'
  if (b.hidden.includes(q.id)) return 'Лот скрыт'
  const w = wallet(b)
  if (w.used >= b.settings.slots) return 'Достигнут лимит позиций'
  if (q.cost > w.free) return 'Недостаточно свободных средств'
  if (q.cost > w.available) return 'Превышен лимит вложений'
  return ''
}
export function reserve(d, q, kind, time, owner, manual = false) {
  const b = current(d)
  if (b.pending) return reject(b, time, 'Уже есть подтверждение')
  if (kind === 'buy') {
    const reason = canBuy(b, q)
    if (reason) return reject(b, time, reason, q)
  }
  b.pending = {
    ...q,
    kind,
    owner,
    manual,
    source: d.source,
    version: b.version,
    until: time + 30000,
    token: d.rev
  }
  push(d, 'confirm')
  return ''
}
export function purchase(b, old, raw, time, auto = false) {
  if (!raw || raw.name !== old.name || raw.key !== old.key || raw.id !== old.id)
    return reject(b, time, 'Лот исчез или изменился', old)
  const q = evaluate(raw, b.settings, time)
  const reason =
    raw.price !== old.price
      ? 'Цена изменилась'
      : raw.bid !== old.bid
        ? 'Заявка изменилась'
        : raw.tradableAt !== old.tradableAt || raw.sales !== old.sales
          ? 'Условия изменились'
          : !q.ok
            ? q.reason
            : canBuy(b, q)
  if (reason) return reject(b, time, reason, old)
  b.cash -= q.cost
  b.positions.push({ ...q, opened: time })
  b.purchased.push(q.id)
  b.history.push({
    time,
    type: 'buy',
    id: q.id,
    name: q.name,
    cost: q.cost,
    note: auto ? 'Виртуально • автоматически' : 'Виртуально'
  })
  b.findings = b.findings.filter((x) => x.id !== q.id)
  return ''
}
export function closing(b, p, quote, time, manual) {
  if (!p) return { ok: false, reason: 'Позиция закрыта' }
  if (!quote) return { ok: false, reason: 'Нет заявки покупателя' }
  if (p.tradableAt > time) return { ok: false, reason: 'Перепродажа ограничена' }
  const q = { ...quote, tradableAt: quote.tradableAt ?? p.tradableAt }
  if (q.name !== p.name || q.key !== p.key) return { ok: false, reason: 'Другая разновидность' }
  const result = sale(q, b.settings, time, manual)
  if (!result.ok) return result
  return {
    ...result,
    id: p.id,
    name: p.name,
    key: p.key,
    cost: p.cost,
    bid: q.bid,
    profit: result.net - p.cost
  }
}
export function sell(b, p, quote, old, time) {
  const q = closing(b, p, quote, time, old.manual)
  if (!q.ok) return reject(b, time, q.reason, old)
  if (old.bid !== q.bid || old.net !== q.net) return reject(b, time, 'Заявка изменилась', old)
  if (!Number.isSafeInteger(b.cash + q.net)) return reject(b, time, 'Переполнение')
  b.cash += q.net
  b.positions = b.positions.filter((x) => x.id !== p.id)
  b.history.push({
    ...q,
    time,
    type: 'sell',
    note: old.manual ? 'Ручная учебная цена' : 'По новой заявке'
  })
  return ''
}
export function scanResult(b, data, list, time, notify) {
  const counts = new Map(),
    best = [],
    s = b.settings
  const skip = (reason) => counts.set(reason, 1 + (counts.get(reason) || 0))
  const ids = new Set(),
    duplicates = new Set()
  for (const q of data.lots) {
    if (ids.has(q.id)) duplicates.add(q.id)
    ids.add(q.id)
  }
  for (const issue of data.issues) skip(issue)
  let partial = data.issues.length > 0
  for (const raw of data.lots) {
    if (duplicates.has(raw.id) || !list.includes(raw.name)) {
      skip('Неоднозначный лот')
      partial = true
      continue
    }
    const q = evaluate(raw, s, time)
    if (!q.ok) {
      skip(q.reason)
      if (/устарела|неверна|Поврежд|Валюта/.test(q.reason)) partial = true
    } else if (b.hidden.includes(q.id)) skip('Лот скрыт')
    else if (b.purchased.includes(q.id)) skip('Уже покупали')
    else best.push(q)
  }
  best.sort(order)
  b.findings = [
    ...best,
    ...b.findings.filter((x) => !list.includes(x.name) && !ids.has(x.id) && evaluate(x, s, time).ok)
  ].sort(order)
  b.analytics = data.analytics
  let sent = 0
  for (const q of best) {
    if (sent >= s.cards) break
    if (q.price >= (b.lows[q.id] ?? Infinity)) continue
    b.lows[q.id] = q.price
    notify(b, { time, name: q.name, id: q.id, price: q.price, profit: q.profit }, sent)
    sent++
  }
  for (const [reason, n] of counts) reject(b, time, reason + ' × ' + n)
  return { best, partial, reasons: [...counts] }
}
export function filtered(b) {
  const rows = b.findings.filter(
    (q) =>
      !b.hidden.includes(q.id) &&
      !b.purchased.includes(q.id) &&
      (b.filter === 'all' || b.filter === classify(q.name))
  )
  return rows.sort(
    b.sort === 'profit'
      ? order
      : b.sort === 'sales'
        ? (a, b) => b.sales - a.sales || order(a, b)
        : (a, b) => a.price - b.price || order(a, b)
  )
}
