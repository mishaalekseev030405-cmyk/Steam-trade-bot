// Один и тот же генератор подаёт данные штатному обработчику выбранной версии.
// Для базы передайте каталог telegram из коммита 01ae643, без аргумента — текущая версия.
import { pathToFileURL, fileURLToPath } from 'node:url'
import { resolve, join } from 'node:path'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { lab, row, name } from '../tests/lab.js'
import { summarizeHistory } from '../tgcloud/lib/estimate.js'
export function history(r, id, price = 420, sales = 37) {
  const time = Math.floor(r.now() / 1000) - 60
  return {
    time,
    data: {
      id,
      format: ['timestamp', 'price_rub', 'price_usd', 'price_eur', 'phase'],
      sales7d: { RUB: sales },
      history: Array.from({ length: sales }, (_, i) => [time - i * 15000, price, 3, 2, ''])
    }
  }
}
export function fixture(n = 120, parts = 1, driver = { lab, row }) {
  const r = driver.lab(
    Array.from({ length: parts }, (_, p) =>
      Array.from({ length: n / parts }, (_, i) => driver.row((p * n) / parts + i))
    )
  )
  r.orders.items = []
  for (let i = 0; i < n; i++) r.fixtures['v2/full-history/' + (1000 + i)] = history(r, 1000 + i)
  return r
}
export function cached(r, i, summarize = summarizeHistory) {
  const code = String(1000 + i),
    data = r.fixtures['v2/full-history/' + code],
    title = name(i)
  return {
    version: 2,
    code,
    name: title,
    currency: 'RUB',
    statsAt: data.time * 1000,
    sales: data.data.sales7d.RUB,
    saved: r.now(),
    series: summarize(data, code, title, r.now())
  }
}
export const requests = (r) => r.calls.filter((k) => /^v2\/full-history\/\d+$/.test(k))
export async function cycle(r, i) {
  const start = 1800000000000 + 300000 * i
  assert.ok(start >= r.now())
  r.add(start - r.now())
  r.manifest.time = r.orders.time = start / 1000 - 1
  if (i) r.manifest.items.push(r.manifest.items.shift())
  const before = requests(r).length
  await r.go((await r.db.get()) ? 'scan' : '/start')
  await r.flush()
  const state = await r.db.get()
  assert.equal(state.job, null)
  const ids = requests(r).slice(before)
  assert.ok(ids.length <= 60)
  return {
    names: state.last.uniqueNames,
    checked: state.last.stats,
    variants: state.last.evaluated,
    assessed: state.last.assessed ?? state.last.evaluated,
    fromCache: state.last.cacheHits,
    historyGET: ids.length,
    allGET: state.last.requests,
    ids
  }
}
export async function benchmark(root) {
  const load = (path) => import(pathToFileURL(join(root, path)))
  const driver = await load('tests/lab.js')
  const { summarizeHistory: summarize } = await load('tgcloud/lib/estimate.js')
  const version = JSON.parse(readFileSync(join(root, 'package.json'))).version
  const report = {
    version,
    synthetic: true,
    epochMs: 1800000000000,
    intervalMs: 300000,
    historyBudget: 60,
    parts: 3
  }
  for (const warm of [0, 60]) {
    const r = fixture(120, 3, driver)
    for (let i = 0; i < warm; i++) await r.db.history(String(1000 + i), cached(r, i, summarize))
    const { ids, ...metrics } = await cycle(r, 0)
    assert.equal(metrics.checked, new Set(ids).size + metrics.fromCache)
    report[warm ? 'warm' : 'cold'] = metrics
  }
  // Контроль при одинаковом фактическом числе GET. Сводки у последних
  // 60 имён в лексикографическом порядке доступны обеим версиям.
  {
    const r = fixture(120, 3, driver)
    const sorted = Array.from({ length: 120 }, (_, i) => i).sort((a, b) =>
      name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0
    )
    for (const i of sorted.slice(60)) await r.db.history(String(1000 + i), cached(r, i, summarize))
    const { ids, ...metrics } = await cycle(r, 0)
    assert.equal(metrics.checked, new Set(ids).size + metrics.fromCache)
    report.warmSuffix = metrics
  }
  const r = fixture(600, 3, driver),
    seen = new Set()
  report.rotation = []
  for (let i = 0; i < 10; i++) {
    const { ids, ...metrics } = await cycle(r, i)
    for (const id of ids) seen.add(id)
    report.rotation.push({ ...metrics, uniqueToDate: seen.size })
  }
  return report
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  console.log(JSON.stringify(await benchmark(resolve(process.argv[2] || '.')), null, 2))
