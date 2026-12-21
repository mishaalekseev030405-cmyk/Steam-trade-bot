import { breakEvenKop } from '../tgcloud/lib/estimate.js'
import { classify, wearMatches } from '../tgcloud/lib/rules.js'

export const DAY = 86400000
export const day = (ms) => Math.floor((ms + 14400000) / DAY)
export const positive = (n) => Number.isSafeInteger(n) && n > 0
export class Blocked extends Error {}
export function need(ok, reason = 'Ответ площадки не подтверждён') {
  if (!ok) throw new Blocked(reason)
}
export const reason = (e) =>
  e instanceof Blocked ? e.message : 'Сбой проверки. Новая операция не отправлена или требует сверки.'
export const fields = {
  budget: ['Общий бюджет', '₽', 1, 100000000],
  perBuy: ['На покупку', '₽', 1, 100000000],
  perName: ['На один вид', '₽', 1, 100000000],
  count: ['Открытых позиций', 'шт.', 1, 50],
  daily: ['Предел потерь за день', '₽', 0, 100000000],
  fee: ['Комиссия аккаунта', '%', 0, 9900],
  buyCost: ['Расходы на вход', '₽', 0, 1000000],
  sellCost: ['Расходы на выход', '₽', 0, 1000000],
  profit: ['Чистая разница от', '₽', 0, 100000000],
  roi: ['Доходность от', '%', 0, 100000],
  loss: ['Убыток на продажу до', '₽', 0, 100000000],
  stale: ['Долгое хранение', 'дн.', 1, 180]
}
export const initialConfig = () => ({
  mode: 'stop',
  revision: 0,
  account: '',
  route: '',
  profit: 5000,
  roi: 1000,
  loss: 0,
  buyCost: 0,
  sellCost: 0,
  stale: 14,
  allowLoss: false
})
export function validate(c) {
  for (const [key, [title, , min, max]] of Object.entries(fields))
    need(
      Number.isSafeInteger(c[key]) && c[key] >= min && c[key] <= max,
      'Укажите в «Лимитах» параметр «' + title + '».'
    )
  need(
    c.perBuy <= c.budget && c.perName <= c.budget,
    'Лимиты покупки и вида должны укладываться в бюджет.'
  )
  need(['STEAM', 'ALFASKIN'].includes(c.route), 'Выберите способ передачи в «Лимитах».')
  need(
    !c.allowLoss || (positive(c.loss) && c.loss <= c.daily),
    'Укажите допустимый убыток в пределах дневного лимита.'
  )
}
export const rate = (value, bp) => Number((BigInt(value) * BigInt(10000 - bp)) / 10000n)
// Никаких округлений до целого процента. Оба ограничения решаются относительно полной себестоимости.
export function economics(price, gross, c, entry = c.buyCost) {
  need(
    positive(price) && positive(gross) && Number.isSafeInteger(c.fee) && c.fee >= 0 && c.fee < 10000,
    'Нужна комиссия аккаунта и положительная цена.'
  )
  const net = rate(gross, c.fee) - c.sellCost,
    cost = price + entry,
    diff = net - cost
  const byROI = Number((BigInt(Math.max(0, net)) * 10000n) / BigInt(10000 + c.roi))
  const max = Math.max(0, Math.min(net - c.profit, byROI, c.perBuy, c.perName, c.budget) - entry)
  return {
    cost,
    gross,
    net,
    commission: gross - net - c.sellCost,
    diff,
    roi: (100 * diff) / cost,
    max,
    be: breakEvenKop(cost, c.sellCost, c.fee),
    stress: rate(rate(gross, 1000), c.fee) - c.sellCost - cost,
    pass: price <= max && diff >= c.profit && BigInt(diff) * 10000n >= BigInt(cost) * BigInt(c.roi)
  }
}
export function quality(l, h, now, minSales = 20) {
  need(
    l.currency === 'RUB' &&
      classify(l.name) &&
      wearMatches(l) &&
      !l.phase &&
      !l.conflict &&
      !l.premium &&
      !l.ambiguous &&
      /^[1-9]\d*_\d+$/.test(l.key) &&
      (!l.realInstance || l.realInstance === l.key.split('_')[1]),
    'Не подтверждены износ или разновидность.'
  )
  need(!l.tradableAt || l.tradableAt <= now, 'Предмет пока нельзя передавать.')
  const fresh = (t, age) => positive(t) && t <= now && now - t <= age
  need(
    h?.schema === 2 &&
      h.name === l.name &&
      h.currency === 'RUB' &&
      positive(h.median7) &&
      fresh(h.at, 10800000) &&
      fresh(h.calculatedAt, 3600000) &&
      fresh(h.latest, 2 * DAY) &&
      h.sales >= Math.max(minSales, 20) &&
      h.n >= 10 &&
      h.days >= 3 &&
      (h.n24 < 3 || positive(h.median24)),
    'Не хватает свежих завершённых продаж.'
  )
}
export function target(l, h, competitor, now, minSales, afterUnlock = false) {
  quality(l, h, now, minSales)
  const base = h.n24 >= 3 ? Math.min(h.median7, h.median24) : h.median7
  // Для Steam дополнительная скидка за время защиты и недавнее снижение.
  const decline =
    h.n24 >= 3
      ? Math.min(1000, Math.max(0, Math.ceil((10000 * (h.median7 - h.median24)) / h.median7)))
      : 0
  const steam = l.source === 'STEAM'
  const volume = Math.min(h.n, h.sales)
  const horizon = steam && !afterUnlock
  if (horizon)
    need(
      Number.isSafeInteger(h.spread7) && h.spread7 >= 0,
      'Обновите историю для оценки недельных колебаний.'
    )
  const volatility = h.spread7 ?? 0
  // Оценка по времени пяти продаж, минимум одни сутки. Исполнение не гарантировано.
  const waitDays = Math.max(1, Math.ceil(35 / volume))
  const extra = horizon
    ? 500 +
      Math.min(2000, Math.ceil(volatility / 2)) +
      Math.max(0, 35 - volume) * 20 +
      (h.partial ? 200 : 0)
    : 0
  const reserve = 500 + extra + decline
  const gross = Math.min(rate(base, reserve), competitor == null ? Infinity : competitor - 1)
  need(positive(gross), 'Неверная цена конкурента.')
  const days = horizon ? 7 : 0
  return {
    gross,
    reserve,
    competitor: competitor ?? null,
    volume,
    volatility,
    days,
    waitDays,
    capitalDays: days + waitDays + (steam ? 7 : 0),
    capitalMax: days + waitDays + (steam ? 8 : 0)
  }
}
export function plan(l, h, competitor, c, now, minSales) {
  const quote = target(l, h, competitor, now, minSales)
  return { ...quote, ...economics(l.price, quote.gross, c) }
}
export function exitPrice(p, quote, c, lossRoom) {
  const cost = p.paid + p.entry
  const floor = breakEvenKop(
    Math.max(1, cost - (c.allowLoss ? Math.min(c.loss, Math.max(0, lossRoom)) : 0)),
    c.sellCost,
    c.fee
  )
  need(positive(floor))
  return Math.max(floor, quote)
}
export const open = (p) => !['closed', 'refund', 'rejected'].includes(p.state)
export const risk = (p) => (p.paid != null ? p.paid + p.entry : p.reserve)
// Только изменения кошелька Market, внешние расходы в него не входят.
export function walletNet(all) {
  return all.reduce(
    (n, p) =>
      n +
      (p.state === 'refund'
        ? -(p.penalty || 0)
        : (p.state === 'closed' ? p.received : 0) -
          (p.paid ?? 0) +
          (p.reversal?.cashVerified ? (p.reversal.compensation ?? 0) : 0)),
    0
  )
}
export function totals(all, c, now, cash = 0) {
  const live = all.filter(open)
  let invested = 0,
    reserved = 0,
    pendingCredit = 0,
    expected = 0,
    actual = 0,
    loss = 0,
    exposedLoss = 0
  const byName = new Map()
  for (const p of all) {
    if (!open(p)) {
      actual += p.result
      if (day(now) === day(p.closed)) loss += Math.max(0, -p.result)
      continue
    }
    const amount = risk(p)
    if (p.paid != null) {
      invested += amount
      if (p.state === 'settling') pendingCredit += p.pendingCredit ?? 0
      if (p.state !== 'review') expected += p.expected ?? 0
    } else reserved += amount
    exposedLoss += p.lossRisk || 0
    byName.set(p.lot.name, (byName.get(p.lot.name) || 0) + amount)
  }
  const free = Math.max(0, (c.budget || 0) + Math.min(0, actual) - invested - reserved)
  return {
    live,
    byName,
    invested,
    reserved,
    pendingCredit,
    expected,
    actual,
    loss,
    exposedLoss,
    free,
    available: Math.max(0, Math.min(free, cash - reserved))
  }
}
export function permit(c, all, lot, cost, cash, now) {
  validate(c)
  need(c.mode === 'run' && c.route === lot.source, 'Покупки выключены для этого способа передачи.')
  const t = totals(all, c, now, cash)
  need(!all.some((p) => p.lot.id === lot.id), 'Лот уже есть в журнале.')
  need(
    !t.live.some((p) => p.unknown || p.pending || p.state === 'review'),
    'Сначала требуется сверка предыдущей операции.'
  )
  need(
    !t.live.some((p) => p.lot.name === lot.name && p.lot.key === lot.key && !p.asset),
    'Ожидается подтверждение владения предметом.'
  )
  need(
    positive(cost) && cost <= c.perBuy && cost <= t.available,
    'Недостаточно свободных денег или превышен лимит покупки.'
  )
  need((t.byName.get(lot.name) || 0) + cost <= c.perName, 'Превышен лимит на вид предмета.')
  need(t.live.length < c.count, 'Достигнут предел числа позиций.')
  need(
    t.loss + t.exposedLoss === 0 || t.loss + t.exposedLoss < c.daily,
    'Достигнут дневной предел потерь.'
  )
}
