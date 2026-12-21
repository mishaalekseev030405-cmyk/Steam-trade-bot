// Чистые функции для CS2 Trade One 2.2. Входные суммы в копейках, ставки в б.п.
// Сводка истории не является заявкой. Никогда не записывать из неё bid.
import { classify, wearMatches, parseAmount } from './rules.js'

const DAY = 86400000
const pos = (n) => Number.isSafeInteger(n) && n > 0
const nn = (n) => Number.isSafeInteger(n) && n >= 0
const fresh = (at, now, max) => pos(at) && at <= now && now - at <= max
const skip = (reason) => ({ eligible: false, reason })

function median(values) {
  const x = values.slice().sort((a, b) => a - b)
  const i = Math.floor(x.length / 2)
  return x.length % 2 ? x[i] : x[i - 1] + Math.floor((x[i] - x[i - 1]) / 2)
}

// Ширина центральных 80% завершённых продаж в базисных пунктах от медианы.
// Единичный ошибочный максимум не должен определять цену выхода на неделю вперёд.
export function weeklySpread(values) {
  const x = values.slice().sort((a, b) => a - b)
  if (!x.length) return null
  const i = Math.floor(x.length / 10)
  const middle =
    x.length % 2 ? x[(x.length - 1) / 2] : Math.floor((x[x.length / 2 - 1] + x[x.length / 2]) / 2)
  return Math.min(100000, Math.ceil((10000 * (x[x.length - 1 - i] - x[i])) / middle))
}

// Использовать только после проверки, что history содержит продажи и цена RUB в рублях.
// Порядок [unixSeconds, rub, usd, eur, phase] проверяем по format. Не суммировать валюты.
// id — из точного сопоставления имени с full-history/all, name — ключ сопоставления.
export function summarizeHistory(response, id, name, now) {
  const d = response?.data,
    at = response?.time * 1000
  if (
    !pos(now) ||
    !pos(response?.time) ||
    !fresh(at, now, 3 * 3600000) ||
    !classify(name) ||
    !/^[1-9]\d{0,14}$/.test(String(id)) ||
    String(d?.id) !== String(id) ||
    (d?.market_hash_name != null && d.market_hash_name !== name) ||
    (response.appid != null && String(response.appid) !== '730') ||
    (d.appid != null && String(d.appid) !== '730') ||
    !Array.isArray(d.history) ||
    !nn(d.sales7d?.RUB)
  )
    return null
  if (
    (d.currency ?? 'RUB') !== 'RUB' ||
    (response.currency ?? 'RUB') !== 'RUB' ||
    d.history.length > 6000
  )
    return null
  const fmt = d.format
  const columns = ['timestamp', 'price_rub', 'price_usd', 'price_eur', 'phase']
  if (!Array.isArray(fmt) || ![4, 5].includes(fmt.length) || fmt.some((key, i) => key !== columns[i]))
    return null
  // Для старого четырёхколоночного формата допустим только явно заданный порядок в сетевом адаптере.
  const sales = d.sales7d.RUB
  const all = [],
    last = [],
    days = new Set()
  let latest = 0,
    oldest = Infinity,
    invalid = 0
  for (const row of d.history) {
    if (
      !Array.isArray(row) ||
      row.length !== fmt.length ||
      (row.length === 5 && row[4] !== '') ||
      !pos(row[0])
    ) {
      invalid++
      continue
    }
    const t = row[0] * 1000
    if (!pos(t) || t > at || t <= now - 7 * DAY) continue
    let x
    try {
      x = parseAmount(row[1])
    } catch {
      invalid++
      continue
    }
    if (!pos(x)) {
      invalid++
      continue
    }
    all.push(x)
    days.add(Math.floor(t / DAY))
    latest = Math.max(latest, t)
    oldest = Math.min(oldest, t)
    if (t > now - DAY) last.push(x)
  }
  if (!all.length) return null
  return {
    schema: 2,
    currency: 'RUB',
    partial:
      all.length !== sales || invalid > 0 || (d.history.length === 6000 && oldest > now - 7 * DAY),
    name,
    id: String(id),
    sales,
    at,
    calculatedAt: now,
    n: all.length,
    n24: last.length,
    days: days.size,
    latest,
    oldest,
    invalid,
    spread7: weeklySpread(all),
    median7: median(all),
    median24: last.length ? median(last) : null
  }
}

const afterFee = (gross, bp) => Number((BigInt(gross) * BigInt(10000 - bp)) / 10000n)
// Минимальная цена с учётом округления комиссии вверх до копейки.
export function breakEvenKop(cost, sellCost, bp) {
  if (!pos(cost) || !nn(sellCost) || !nn(bp) || bp >= 10000) return null
  const k = BigInt(10000 - bp)
  const price = Number(((BigInt(cost) + BigInt(sellCost)) * 10000n + k - 1n) / k)
  return pos(price) ? price : null
}

// Настройки f — из rules.js. По умолчанию резерв 5%. Ставка 500 означает 5%.
// otherAsk — независимое активное предложение на сопоставимый предмет из того же снимка.
// Его отсутствие не означает отсутствие конкурентов.
export function estimate(l, h, f, now, { reserveBp = 500, otherAsk = null } = {}) {
  if (
    !l ||
    !pos(now) ||
    !fresh(l.at, now, 300000) ||
    l.currency !== 'RUB' ||
    !pos(l.price) ||
    typeof l.id !== 'string' ||
    !/^[1-9]\d{0,29}$/.test(l.id) ||
    !classify(l.name) ||
    !wearMatches(l) ||
    l.phase ||
    l.premium ||
    l.ambiguous ||
    !/^[1-9]\d*_\d+$/.test(l.key) ||
    (l.realInstance != null && String(l.realInstance) !== l.key.split('_')[1]) ||
    (l.tradableAt != null && (!nn(l.tradableAt) || l.tradableAt > now))
  )
    return skip('Лот или разновидность не подтверждены')
  if (
    !f ||
    ![f.min, f.max, f.limit, f.sales, f.profit, f.roi, f.buyCost, f.sellCost, f.fee, reserveBp].every(
      nn
    ) ||
    f.fee >= 10000 ||
    reserveBp >= 10000
  )
    return skip('Неверные настройки')
  const cost = l.price + f.buyCost
  if (!pos(cost) || cost > f.limit || l.price < f.min || l.price > f.max) return skip('Цена или бюджет')
  if (
    !h ||
    h.schema !== 2 ||
    h.currency !== 'RUB' ||
    h.name !== l.name ||
    !fresh(h.at, now, 10800000) ||
    !fresh(h.calculatedAt, now, 3600000) ||
    !fresh(h.latest, now, 2 * DAY) ||
    !nn(h.sales) ||
    h.sales < f.sales ||
    !pos(h.n) ||
    h.n < 10 ||
    !pos(h.days) ||
    h.days < 3 ||
    !nn(h.n24) ||
    h.n24 > h.n ||
    !pos(h.median7) ||
    (h.n24 >= 3 && !pos(h.median24))
  )
    return skip('Недостаточно свежих продаж')
  const base = h.n24 >= 3 ? Math.min(h.median7, h.median24) : h.median7
  let gross = afterFee(base, reserveBp)
  if (otherAsk != null) {
    if (!pos(otherAsk)) return skip('Не подтверждена цена конкурента')
    gross = Math.min(gross, otherAsk - 1)
  }
  if (!pos(gross)) return skip('Нет оценки')
  const fee = gross - afterFee(gross, f.fee)
  const net = gross - fee - f.sellCost,
    diff = net - cost
  const be = breakEvenKop(cost, f.sellCost, f.fee)
  if (!pos(be) || !Number.isSafeInteger(diff)) return skip('Невозможно рассчитать')
  const eligible = diff >= f.profit && BigInt(diff) * 10000n >= BigInt(cost) * BigInt(f.roi)
  const stressedGross = afterFee(gross, 1000)
  return {
    kind: 'history',
    eligible,
    reason: eligible ? '' : 'Ниже порога',
    gross,
    base,
    cost,
    fee,
    reserveBp,
    otherAsk,
    net,
    diff,
    roiPct: (diff / cost) * 100,
    breakEven: be,
    stressDiff: afterFee(stressedGross, f.fee) - f.sellCost - cost,
    thinDay: h.n24 < 3,
    unknownHold: l.tradableAt == null
  }
}
