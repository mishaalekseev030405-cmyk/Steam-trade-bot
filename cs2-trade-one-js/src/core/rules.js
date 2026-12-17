// Все суммы в копейках, ставки в базисных пунктах. Умножение только в BigInt.
export const start = 300000
export const fields = {
  limit: ['Лимит вложений', '₽', 0, 10000000, 300000],
  min: ['Мин. цена', '₽', 0.01, 1000000, 5000],
  max: ['Макс. цена', '₽', 0.01, 1000000, 50000],
  profit: ['Мин. прибыль', '₽', 0, 1000000, 5000],
  roi: ['Мин. доходность', '%', 0, 100, 1000],
  ratio: ['Заявка / цена', '×', 1, 100, 112],
  sales: ['Продажи за 7 дней', 'шт.', 0, 1000000, 20],
  fee: ['Комиссия', '%', 0, 99.99, 1000],
  buyCost: ['Расходы на покупку', '₽', 0, 1000000, 0],
  sellCost: ['Расходы на продажу', '₽', 0, 1000000, 0],
  slots: ['Открытые позиции', 'шт.', 1, 100, 3],
  interval: ['Интервал', 'мин', 1, 1440, 5],
  batch: ['Размер партии', 'шт.', 1, 20, 20],
  cards: ['Уведомления за цикл', 'шт.', 1, 5, 5],
  quotes: ['Возраст котировок', 'мин', 1, 60, 5],
  stats: ['Возраст статистики', 'ч', 1, 24, 3]
}
export const defaults = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v[4]]))
const integer = (n) => Number.isSafeInteger(n) && n >= 0
export function parseAmount(raw) {
  if (!['number', 'string'].includes(typeof raw)) throw Error('Введите сумму')
  const s = String(raw).trim()
  if (!/^\d{1,14}([.,]\d{1,2})?$/.test(s)) throw Error('Введите число с точностью до сотых')
  const [whole, part = ''] = s.split(/[.,]/)
  const n = Number(whole + part.padEnd(2, '0'))
  if (!integer(n)) throw Error('Слишком большое число')
  return n
}
export const scale = (k) => (['₽', '%', '×'].includes(fields[k][1]) ? 100 : 1)
export function settings(old, k, raw) {
  if (!Object.hasOwn(fields, k)) throw Error('Неизвестный параметр')
  const [, unit, lo, hi] = fields[k],
    factor = scale(k)
  const value =
    factor === 100 ? parseAmount(raw) : /^\d{1,9}$/.test(String(raw).trim()) ? Number(raw) : NaN
  if (!integer(value) || value < Math.round(lo * factor) || value > Math.round(hi * factor))
    throw Error('Допустимо от ' + lo + ' до ' + hi + ' ' + unit + (factor === 1 ? ' • целое число' : ''))
  const next = { ...old, [k]: value }
  if (next.min > next.max) throw Error('Минимум выше максимума')
  return next
}
export function classify(name) {
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 200 ||
    /[\u0000-\u001f]|doppler|fade|heat treated|case hardened|blue gem|slaughter|crimson web|marble|tiger tooth|pattern|ruby|emerald|sapphire|black pearl|ch blue|diamond gem/i.test(
      name
    )
  )
    return null
  if (/ Case(?: \d+)?$/.test(name) && !name.includes('|')) return 'case'
  return /^.+ \| .+ \((Factory New|Minimal Wear|Field-Tested|Well-Worn|Battle-Scarred)\)$/.test(name)
    ? 'skin'
    : null
}
function wearMatches(q) {
  if (q.float == null || classify(q.name) === 'case') return true
  if (!/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(String(q.float))) return false
  const value = Number(q.float)
  const wear =
    value < 0.07
      ? 'Factory New'
      : value < 0.15
        ? 'Minimal Wear'
        : value < 0.38
          ? 'Field-Tested'
          : value < 0.45
            ? 'Well-Worn'
            : 'Battle-Scarred'
  return q.name.endsWith('(' + wear + ')')
}
const fresh = (at, now, ttl) => integer(at) && at <= now && now - at <= ttl
const fail = (reason) => ({ ok: false, reason })
export function sale(q, s, now, manual = false) {
  if (!q || !integer(q.bid) || !q.bid) return fail('Нет заявки покупателя')
  if (q.currency !== 'RUB') return fail('Валюта не RUB')
  if (!integer(q.tradableAt ?? 0) || q.tradableAt > now) return fail('Перепродажа ограничена')
  if (!manual) {
    if (
      !classify(q.name) ||
      !wearMatches(q) ||
      q.premium ||
      q.ambiguous ||
      q.phase ||
      q.bidName !== q.name ||
      !/^\d+_\d+$/.test(q.key) ||
      q.bidKey !== q.key ||
      (q.realInstance != null && q.realInstance !== q.key.split('_')[1])
    )
      return fail('Разновидность не подтверждена')
    if (!fresh(q.bidAt, now, s.quotes * 60000)) return fail('Заявка устарела или дата неверна')
  }
  const fee = Number((BigInt(q.bid) * BigInt(s.fee) + 9999n) / 10000n)
  const net = q.bid - fee - s.sellCost
  if (!integer(net)) return fail('Расходы превышают выручку')
  return { ok: true, fee, net, rate: s.fee, sellCost: s.sellCost }
}
export function evaluate(q, s, now) {
  if (
    !q ||
    typeof q.id !== 'string' ||
    !/^\d{1,30}$/.test(q.id) ||
    !integer(q.price) ||
    !q.price ||
    !integer(q.sales)
  )
    return fail('Повреждённые данные лота')
  if (!fresh(q.at, now, s.quotes * 60000)) return fail('Цена устарела или дата неверна')
  if (!fresh(q.statsAt, now, s.stats * 3600000)) return fail('Статистика устарела или дата неверна')
  const result = sale(q, s, now)
  if (!result.ok) return result
  const cost = q.price + s.buyCost,
    profit = result.net - cost
  if (!integer(cost)) return fail('Переполнение')
  const reason =
    q.price < s.min || q.price > s.max
      ? 'Вне диапазона цен'
      : q.sales < s.sales
        ? 'Мало продаж за 7 дней'
        : BigInt(q.bid) * 100n < BigInt(s.ratio) * BigInt(q.price)
          ? 'Низкое отношение заявки к цене'
          : profit < s.profit
            ? 'Недостаточная прибыль'
            : BigInt(profit) * 10000n < BigInt(cost) * BigInt(s.roi)
              ? 'Недостаточная доходность'
              : ''
  return {
    ...q,
    ...result,
    ok: !reason,
    reason,
    profit,
    cost,
    buyCost: s.buyCost,
    roi: (profit / cost) * 100,
    checked: now
  }
}
export const order = (a, b) =>
  b.profit - a.profit || b.sales - a.sales || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
export function wallet(b) {
  const reserved = b.pending?.kind === 'buy' ? b.pending.cost : 0
  const invested = b.positions.reduce((sum, p) => sum + p.cost, 0)
  const free = b.cash - reserved
  const available = Math.max(0, Math.min(free, b.settings.limit - invested - reserved))
  return { reserved, invested, free, available, used: b.positions.length + Number(!!reserved) }
}
export function report(b, now, days) {
  const day = 86400000,
    offset = 4 * 3600000
  const from = days ? Math.floor((now + offset) / day) * day - offset - (days - 1) * day : 0
  const rows = b.history.filter((x) => x.time >= from && x.time <= now)
  const closed = rows.filter((x) => x.type === 'sell')
  const scans = rows.filter((x) => x.type === 'scan')
  const sum = (arr, fn) => arr.reduce((s, x) => s + fn(x), 0)
  return {
    ...wallet(b),
    start,
    scans: scans.length,
    found: sum(scans, (x) => x.count),
    closed: closed.length,
    wins: closed.filter((x) => x.profit > 0).length,
    losses: closed.filter((x) => x.profit < 0).length,
    fee: sum(closed, (x) => x.fee),
    profit: sum(closed, (x) => x.profit),
    average: closed.length ? sum(closed, (x) => (100 * x.profit) / x.cost) / closed.length : null
  }
}
export const labels = {
  buy: 'Покупка',
  sell: 'Продажа',
  reject: 'Отказ',
  scan: 'Проверка',
  error: 'Сбой'
}
export function csv(rows) {
  const quote = (x) => {
    const v = String(x ?? '')
    return (
      '"' +
      (typeof x === 'string' && /^[\s\uFEFF]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(v) ? "'" : '') +
      v.replaceAll('"', '""') +
      '"'
    )
  }
  return (
    '\uFEFF' +
    [
      [
        'Дата UTC',
        'Действие',
        'Лот',
        'Название',
        'Расход, коп.',
        'Заявка, коп.',
        'Комиссия, коп.',
        'Чистыми, коп.',
        'Итог, коп.',
        'Комментарий'
      ],
      ...rows.map((x) => [
        new Date(x.time).toISOString(),
        labels[x.type],
        x.id,
        x.name,
        x.cost,
        x.bid,
        x.fee,
        x.net,
        x.profit,
        x.note
      ])
    ]
      .map((row) => row.map(quote).join(';'))
      .join('\r\n')
  )
}
