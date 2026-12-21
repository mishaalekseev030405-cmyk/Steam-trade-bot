// Локальный короткий цикл на тех же задачах, что в облаке. В отчёт идут только
// агрегаты и публичные поля контрольных лотов, без cookie и идентификаторов продавцов.
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { Audit } from './audit.js'
import { snapshotKey } from '../tgcloud/lib/market.js'
import { memory } from '../tests/lab.js'
import { engine, storage, PARTS } from '../tgcloud/lib/run.js'
import { detail, views, manifest, orders, catalog, validTime, MAX_BYTES } from '../tgcloud/lib/market.js'
const audit = new Audit()
const cycle = process.argv.includes('--cycle')
const started = Date.now(),
  queue = [],
  log = [],
  indexes = new Map(),
  sampleRows = new Map()
const info = new Map(),
  batches = new Map(),
  sources = new Map(),
  formats = new Set(),
  problems = []
let previous = 0,
  index,
  history,
  orderData,
  blockedUntil = 0,
  peakBytes = 0,
  historySizes = [],
  zeroRub = 0,
  unsorted = 0
let historyRows = 0,
  truncated = 0,
  gaps = 0,
  weeklyDiff = 0,
  phaseRows = 0
const iso = (n) => (n ? new Date(n).toISOString() : null)
const net = async (url, opt) => {
  assert.equal(opt.method, 'GET')
  assert.equal(opt.redirect, 'error')
  if (blockedUntil > Date.now()) throw Error('Источник попросил подождать')
  await wait(Math.max(0, previous + 350 - Date.now()))
  previous = Date.now()
  let res
  try {
    res = await fetch(url, { ...opt, signal: AbortSignal.timeout(20000) })
  } catch (e) {
    log.push({
      path: url.split('/api/')[1].slice(0, -5),
      status: e.name === 'TimeoutError' ? 'timeout' : 'offline'
    })
    throw e
  }
  const key = url.split('/api/')[1].slice(0, -5),
    record = { path: key, status: res.status }
  log.push(record)
  if (!res.ok) {
    if (res.status === 429 || res.headers.has('retry-after')) {
      const val = res.headers.get('retry-after')
      blockedUntil =
        val && /^\d+$/.test(val)
          ? Date.now() + Number(val) * 1000
          : Date.parse(val) || Date.now() + 300000
    }
    return res
  }
  assert.equal(res.url, url)
  const buf = await res.arrayBuffer()
  record.bytes = buf.byteLength
  assert.ok(record.bytes <= MAX_BYTES)
  const data = JSON.parse(new TextDecoder().decode(buf))
  record.sourceUTC = iso(data.time * 1000)
  if (key === manifest) {
    index = data
    const signature = snapshotKey(data)
    if (!indexes.has(signature))
      indexes.set(signature, { time: record.sourceUTC, files: data.items.length, read: [] })
  } else if (key === orders) orderData = data
  else if (key === catalog) history = data.history
  else if (key.startsWith('full-export/')) {
    assert.ok(Array.isArray(data))
    const pos = index.items.indexOf(key.split('/')[1] + '.json')
    assert.ok(pos >= 0)
    indexes.get(snapshotKey(index)).read.push(pos + 1)
    audit.read(index, key.split('/')[1] + '.json')
    record.rows = data.length
    assert.deepEqual(index.format.slice(0, 6), [
      'price',
      'id',
      'market_hash_name',
      'classid',
      'instanceid',
      'real_instance'
    ])
    for (const [i, row] of data.entries()) {
      const source = row[index.format.indexOf('source')]
      sources.set(source, (sources.get(source) || 0) + 1)
      if (row[0] >= 5000 && row[0] <= 50000)
        sampleRows.set(key.split('/')[1] + '_' + row[1], { row: i + 1, primary: row.slice(0, 6) })
    }
  } else {
    const d = data.data,
      h = d?.history
    if (Array.isArray(h)) {
      formats.add(JSON.stringify(d.format))
      historySizes.push(h.length)
      if (h.length === 6000) truncated++
      historyRows += h.length
      let n = 0
      for (const [i, x] of h.entries()) {
        if (x[0] > data.time - 604800 && x[0] <= data.time) n++
        if (i && x[0] > h[i - 1][0]) unsorted++
        if (x[1] === 0) zeroRub++
        if (x[1] == null || x.length !== d.format?.length) gaps++
        if (x[4]) phaseRows++
      }
      if (d.sales7d?.RUB !== n) weeklyDiff++
    }
  }
  record.ms = Date.now() - previous
  return { ok: true, url: res.url, headers: res.headers, json: async () => data }
}
const kv = memory(),
  set = kv.set,
  swap = kv.compareAndSwap
function measure(v) {
  peakBytes = Math.max(peakBytes, Buffer.byteLength(JSON.stringify(v)))
}
kv.set = async (k, v) => {
  measure(v)
  if (k.includes('/sales/')) info.set(v.name, v)
  if (Array.isArray(v) && v[0]?.lots && v[0].code !== undefined) {
    for (const group of v) for (const l of group.lots) batches.set(l.id, l)
  }
  return set.call(kv, k, v)
}
kv.compareAndSwap = async (k, a, v) => {
  measure(v)
  return swap.call(kv, k, a, v)
}
const db = storage(kv, 'test')
const env = {
  db,
  now: Date.now,
  fetcher: net,
  onAssess: (e) => audit.assess(e),
  partsPerRun: cycle ? PARTS : 1,
  enqueue: async (_, input, options) => queue.push({ input, delay: options.delay })
}
await db.init()
await engine(env).start('manual')
let tasks = 0
while (queue.length) {
  assert.ok(++tasks <= 90)
  const { input, delay } = queue.shift()
  await wait(delay * 1000)
  await engine(env).run(input)
}
const finished = Date.now(),
  s = await db.get()
const { raw, found, history: estimates } = views(s, finished)
if (
  s.last?.parts !== (cycle ? Math.min(PARTS, index?.items?.length) : 1) ||
  !validTime(s.last?.at, finished)
)
  problems.push('Нет ожидаемого количества свежих частей')
if (!orderData || !validTime(s.last?.quotes, finished)) problems.push('Заявки отсутствуют или устарели')
if (!history || !info.size) problems.push('Нет обработанной истории')
if (s.last?.incomplete) problems.push(s.last.incomplete)
if (audit.checked.size !== (s.last?.stats || 0) || audit.priced.size !== (s.last?.assessed || 0))
  problems.push('Расхождение независимых счётчиков')
if (log.length > 96 || log.filter((e) => /^v2\/full-history\/\d+$/.test(e.path)).length > 60)
  problems.push('Лимит запросов')
const near = []
for (const l of batches.values()) {
  const stats = info.get(l.name)
  if (!stats) continue
  const q = detail(
    { ...l, series: stats.series, statsAt: stats.statsAt, sales: stats.sales },
    s,
    finished
  )
  if (q && !q.ok && !q.scenario?.eligible && q.scenario?.gross) near.push(q)
}
const unique = new Set()
const samples = [...found, ...estimates, ...near.sort((a, b) => b.scenario.diff - a.scenario.diff)]
  .filter((l) => {
    if (unique.has(l.name)) return false
    unique.add(l.name)
    return true
  })
  .slice(0, 3)
  .map((l) => {
    const source = sampleRows.get(l.file + '_' + l.id)
    assert.ok(source)
    const p = source.primary
    assert.equal(p[0], l.price)
    assert.equal(p[2], l.name)
    assert.equal(String(p[3]) + '_' + p[4], l.key)
    assert.equal(String(history[l.name]), info.get(l.name).code)
    return {
      kind: l.ok ? 'bid' : l.scenario.eligible ? 'history' : 'near',
      name: l.name,
      file: l.file,
      row: source.row,
      primary: source.primary,
      id: l.id,
      source: l.source,
      snapshotUTC: iso(l.at),
      priceKop: l.price,
      sales7d: l.sales,
      statsUTC: iso(l.statsAt),
      historyId: info.get(l.name).code,
      summary: l.series,
      rival: l.rival ?? null,
      scenario: l.scenario ?? null,
      exact: l.ok ? { bid: l.bid, profit: l.profit } : null
    }
  })
const sizes = log.filter((x) => x.rows).map((x) => x.bytes)
console.log(
  JSON.stringify(
    {
      version: '2.2.0',
      realMarket: true,
      execution: 'local-node-queue',
      ...audit.report(),
      started: iso(started),
      finished: iso(finished),
      elapsedMs: finished - started,
      tasks,
      requests: log.length,
      historyRequests: log.filter((e) => /^v2\/full-history\/\d+$/.test(e.path)).length,
      responses: log.reduce((a, e) => {
        a[e.status] = (a[e.status] || 0) + 1
        return a
      }, {}),
      bytes: log.reduce((n, r) => n + (r.bytes || 0), 0),
      peakKVBytes: peakBytes,
      files: [...indexes.values()],
      offerFields: index?.format,
      sources: Object.fromEntries(sources),
      offerSizes: [Math.min(...sizes), Math.max(...sizes)],
      orderFields: orderData ? [...new Set(Object.values(orderData.items).flatMap(Object.keys))] : [],
      orderCount: orderData ? Object.keys(orderData.items).length : 0,
      orderBytes: log.filter((r) => r.path === orders).at(-1)?.bytes,
      historyEntries: Object.keys(history || {}).length,
      historyFields: [...formats].map((x) => JSON.parse(x)),
      historyRows,
      historySizes: [Math.min(...historySizes), Math.max(...historySizes)],
      truncated,
      zeroRub,
      gaps,
      phaseRows,
      unsorted,
      weeklyDiff,
      status: s.status,
      errors: [...new Set([s.failed, ...(s.last?.errors || [])].filter(Boolean))],
      counts: s.last,
      found: found.length,
      estimates: estimates.length,
      raw: raw.length,
      pricedRejected: near.length,
      samples,
      problems
    },
    null,
    2
  )
)
if (problems.length) process.exitCode = 1
