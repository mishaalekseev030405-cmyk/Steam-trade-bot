// Публичная выборка. Без ключей, реальных заявок, Telegram или доступа к рабочей SQLite.
// Запуск из каталога проекта командой node server/probe.mjs
import { read, manifest, inspectIndex, select, catalog } from '../tgcloud/lib/market.js'
import { marketFetch } from './run.mjs'
import { summarizeHistory } from '../tgcloud/lib/estimate.js'
import { initial } from '../tgcloud/lib/run.js'
import { setTimeout as wait } from 'node:timers/promises'
import { initialConfig, plan } from './strategy.mjs'
const get = async (path) => {
  await wait(800)
  return read(marketFetch, path)
}
const m = await get(manifest),
  time = inspectIndex(m)
const s = initial()
const result = {
  snapshotUTC: new Date(time).toISOString(),
  manifestParts: m.items.length,
  authenticated: false,
  privateRequests: 0,
  parts: [],
  sample: []
}
const groups = new Map()
for (const i of [0, Math.floor(m.items.length / 2), m.items.length - 1]) {
  const part = m.items[i].replace('.json', '')
  const data = await get('full-export/' + part)
  const { lots, bad } = select(data, m, part, s, Date.now())
  const withId = lots.filter((x) => x.offerAsset)
  result.parts.push({
    index: i + 1,
    part,
    rows: data.length,
    selected: lots.length,
    withAsset: withId.length,
    bad
  })
  for (const x of withId) {
    const key = JSON.stringify([x.name, x.source, x.key])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(x)
  }
}
const { history } = await get(catalog)
for (const offers of [...groups.values()].sort((a, b) => b.length - a.length)) {
  const [l, r] = offers.sort((a, b) => a.price - b.price)
  if (!r || !history[l.name] || result.sample.some((x) => x.name === l.name)) continue
  const id = String(history[l.name]),
    data = await get('v2/full-history/' + id)
  const h = summarizeHistory(data, id, l.name, Date.now())
  const sample = {
    name: l.name,
    source: l.source,
    offersInSample: offers.length,
    lowestKop: l.price,
    nextKop: r.price,
    sales7d: h?.sales,
    median7Kop: h?.median7
  }
  try {
    const p = plan(
      l,
      h,
      r.price,
      { ...initialConfig(), fee: 1000, perBuy: 50000, perName: 50000, budget: 300000 },
      Date.now()
    )
    sample.netDiffKop = p.diff
    sample.passesThresholds = p.pass
  } catch (e) {
    sample.skip = e.message
  }
  result.sample.push(sample)
  if (result.sample.length === 4) break
}
result.checkedUTC = new Date().toISOString()
console.log(JSON.stringify(result, null, 2))
