import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { DAY, initialConfig, economics, plan, need, target, exitPrice } from './strategy.mjs'
import { weeklySpread } from '../tgcloud/lib/estimate.js'
import { parseAmount } from '../tgcloud/lib/rules.js'
import { setTimeout as delay } from 'node:timers/promises'

const names = [
  'AWP | Acheron (Field-Tested)',
  'P250 | Contaminant (Field-Tested)',
  'Desert Eagle | Serpent Strike (Minimal Wear)',
  'Prisma Case',
  'Revolution Case',
  'Glove Case',
  'AK-47 | Slate (Field-Tested)',
  'AWP | Worm God (Factory New)',
  'Glock-18 | Water Elemental (Field-Tested)',
  'Glock-18 | Moonrise (Minimal Wear)'
]
const median = (values) => {
  const a = values.sort((a, b) => a - b),
    k = Math.floor(a.length / 2)
  return !a.length ? null : a.length % 2 ? a[k] : Math.floor((a[k] + a[k - 1]) / 2)
}
export function sample(set) {
  const { a, name, id } = set
  need(
    String(a.data.id) === id &&
      a.data.format.join(',') === 'timestamp,price_rub,price_usd,price_eur,phase' &&
      Number.isSafeInteger(a.time)
  )
  const rows = a.data.history
    .filter((x) => x[4] === '' && Number.isSafeInteger(x[0]) && x[0] <= a.time && x[1] > 0)
    .map((x) => [x[0] * 1000, parseAmount(x[1])])
    .sort((a, b) => a[0] - b[0])
  return {
    name,
    id,
    rows,
    asOf: a.time * 1000,
    sha256: createHash('sha256').update(JSON.stringify(rows)).digest('hex')
  }
}
// Продажа в момент t служит гипотетическим входом. До неё доступны только цены строго раньше t.
// Продажа открытой позиции возможна лишь на следующей подходящей сделке после выставления.
export function simulate(series, source, end) {
  const c = {
    ...initialConfig(),
    route: source,
    budget: 300000,
    perBuy: 50000,
    perName: 50000,
    count: 6,
    fee: 1000
  }
  const start = end - 180 * DAY
  const stream = series
    .flatMap(({ name, rows }) =>
      rows
        .filter(([t]) => t <= end && t >= start - 7 * DAY)
        .map(([time, price]) => ({ name, time, price }))
    )
    .sort((a, b) => a.time - b.time)
  const past = new Map(),
    positions = new Map(),
    decisions = []
  let checked = 0,
    pnl = 0,
    settled = 0,
    used = 0,
    peak = 0,
    skipped = 0
  for (const { name, time, price } of stream) {
    for (const [k, p] of positions)
      if (p.release && p.release <= time) {
        positions.delete(k)
        used -= p.paid
        pnl += p.net - p.paid
        settled++
      }
    const q = past.get(name) || []
    while (q.length && q[0].time <= time - 7 * DAY) q.shift()
    const lot = { name, time, price }
    q.push(lot)
    past.set(name, q)
    if (time < start) continue
    const p = positions.get(name)
    if (p && (p.release || time < p.listed)) continue
    if (
      !p &&
      (price < 5000 ||
        price > 50000 ||
        positions.size >= c.count ||
        used + price > c.budget + Math.min(0, pnl))
    )
      continue
    const prior = q.filter((x) => x.time < time)
    if (prior.length < 20 || time - prior[0].time < 2 * DAY) continue
    const day = prior.filter((x) => x.time > time - DAY)
    const h = {
      name,
      at: time,
      calculatedAt: time,
      latest: prior.at(-1).time,
      schema: 2,
      currency: 'RUB',
      sales: prior.length,
      n: prior.length,
      n24: day.length,
      days: new Set(prior.map((x) => Math.floor(x.time / DAY))).size,
      spread7: weeklySpread(prior.map((x) => x.price)),
      median7: median(prior.map((x) => x.price)),
      median24: median(day.map((x) => x.price))
    }
    if (p) {
      // Проверка выхода пользуется исключительно ценами, известными до следующей продажи.
      try {
        const q = target({ ...lot, currency: 'RUB', source, key: '1_0' }, h, null, time, 20, true)
        p.ask = exitPrice({ ...p, entry: 0 }, q.gross, c, 0)
      } catch {
        continue
      }
      if (price >= p.ask) {
        p.net = economics(p.paid, p.ask, c).net
        p.release = time + (source === 'STEAM' ? 8 * DAY : 1)
      }
      continue
    }
    let r
    try {
      r = plan({ ...lot, currency: 'RUB', source, key: '1_0' }, h, null, c, time)
    } catch {
      skipped++
      continue
    }
    checked++
    if (!r.pass) continue
    const entry = {
      name,
      time,
      paid: price,
      ask: r.gross,
      listed: time + (source === 'STEAM' ? 7 * DAY : 3600000)
    }
    positions.set(name, entry)
    used += price
    peak = Math.max(peak, used)
    decisions.push({ name, time, price, ask: r.gross, lastKnown: h.latest })
  }
  for (const [k, p] of positions)
    if (p.release && p.release <= end) {
      positions.delete(k)
      used -= p.paid
      pnl += p.net - p.paid
      settled++
    }
  return {
    source,
    checked,
    skipped,
    entered: decisions.length,
    settled,
    unsold: [...positions.values()].filter((p) => !p.release).length,
    unsettled: [...positions.values()].filter((p) => p.release).length,
    tiedKop: used,
    peakKop: peak,
    modelClosedKop: pnl,
    ifOpenWorthZeroKop: pnl - used,
    positions: [...positions.values()],
    decisions
  }
}
async function load() {
  const dir = process.argv[2]
  if (dir)
    return readdirSync(dir)
      .filter((p) => /^prices-\d+\.json$/.test(p))
      .sort()
      .map((p) => sample(JSON.parse(readFileSync(join(dir, p)))))
  const get = async (path) => {
    await delay(600)
    const r = await fetch('https://market.csgo.com/api/v2/full-history/' + path + '.json', {
      redirect: 'error',
      signal: AbortSignal.timeout(18000)
    })
    need(r.ok, 'Получение истории остановлено. HTTP ' + r.status)
    return r.json()
  }
  const dict = await get('all'),
    out = []
  for (const name of names) {
    const id = String(dict.history[name])
    need(/^\d+$/.test(id))
    out.push(sample({ name, id, a: await get(id) }))
  }
  return out
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const series = await load(),
    end = Math.min(...series.map((x) => x.asOf))
  const report = {
    hypothetical: true,
    realHistoricalSales: true,
    executableQuotes: false,
    cutoffUTC: new Date(end).toISOString(),
    assumptions:
      '180 дней. Цена сделки вместо доступной оферты. Переоценка после разблокировки только по прошлым продажам. Для Steam защита 7 дней, удержание 8 дней. Комиссия 10%. Без книги заявок, очереди, расходов и отмен. Непроданные не считаются прибылью.',
    samples: series.map(({ rows, ...x }) => ({
      ...x,
      rows: rows.length,
      firstUTC: new Date(rows[0][0]).toISOString()
    })),
    runs: ['STEAM', 'ALFASKIN'].map((source) => simulate(series, source, end))
  }
  console.log(JSON.stringify(report, null, 2))
}
