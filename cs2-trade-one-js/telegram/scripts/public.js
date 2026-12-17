// Явно запускаемый локальный замер. В tgcloud/ этот модуль не загружается.
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { memory } from '../tests/lab.js'
import { engine, storage, initial, PARTS } from '../tgcloud/lib/run.js'
import {
  views,
  select,
  manifest,
  orders,
  catalog,
  read,
  validTime,
  sales,
  MAX_BYTES
} from '../tgcloud/lib/market.js'
import { parseAmount } from '../tgcloud/lib/rules.js'

const cycle = process.argv.includes('--cycle')
const started = Date.now(),
  queue = [],
  log = [],
  samples = [],
  indexes = new Map()
let lastRequest = 0,
  index,
  history,
  orderData,
  blockedUntil = 0
const positions = new Set()
const iso = (n) => (n ? new Date(n).toISOString() : null)
const net = async (url, opt) => {
  assert.equal(opt.method, 'GET')
  assert.equal(opt.redirect, 'error')
  if (blockedUntil > Date.now()) throw Error('Источник попросил подождать')
  await wait(Math.max(0, lastRequest + 350 - Date.now()))
  lastRequest = Date.now()
  const res = await fetch(url, { ...opt, signal: AbortSignal.timeout(20000) })
  const key = url.split('/api/')[1].slice(0, -5)
  const record = { path: key, status: res.status }
  log.push(record)
  if (!res.ok) {
    if (res.status === 429 || res.headers.has('retry-after')) blockedUntil = Date.now() + 300000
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
    const signature = data.items.slice().sort().join(',')
    if (!indexes.has(signature))
      indexes.set(signature, { time: record.sourceUTC, files: data.items.length, read: [] })
  } else if (key === orders) orderData = data
  else if (key === catalog) history = data.history
  else if (key.startsWith('full-export/')) {
    assert.ok(Array.isArray(data))
    const pos = index.items.indexOf(key.split('/')[1] + '.json')
    assert.ok(pos >= 0)
    positions.add(pos)
    indexes.get(index.items.slice().sort().join(',')).read.push(pos + 1)
    record.rows = data.length
    if (!samples.length) {
      const rows = select(data, index, pos, initial(), Date.now())
      // Независимое чтение первых шести полей первичной таблицы котировок.
      assert.deepEqual(index.format.slice(0, 6), [
        'price',
        'id',
        'market_hash_name',
        'classid',
        'instanceid',
        'real_instance'
      ])
      const wanted = ['Prisma Case', 'Clutch Case', 'UMP-45 | Urban DDPAT (Field-Tested)']
      for (const nm of [...wanted, ...new Set(rows.lots.map((x) => x.name))]) {
        const lot = rows.lots.filter((x) => x.name === nm).sort((a, b) => a.price - b.price)[0]
        if (!lot || samples.some((s) => s.name === nm)) continue
        const i = data.findIndex((x) => String(x[1]) === lot.id)
        const raw = data[i].slice(0, 6)
        assert.equal(String(raw[3]) + '_' + raw[4], lot.key)
        assert.equal(raw[2], lot.name)
        assert.equal(Number(raw[0]), lot.price)
        samples.push({
          file: key,
          row: i + 1,
          sourceUTC: iso(index.time * 1000),
          raw,
          name: nm,
          id: lot.id,
          priceKop: lot.price,
          priceRUB: (lot.price / 100).toFixed(2)
        })
        if (samples.length === 3) break
      }
    }
  }
  record.ms = Date.now() - lastRequest
  return { ok: true, url: res.url, headers: res.headers, json: async () => data }
}
const db = storage(memory(), 'test'),
  now = () => Date.now()
const env = {
  db,
  now,
  fetcher: net,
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
const { raw, found } = views(s, finished)
const end = log.length
const problems = []
if (
  s.last?.parts !== (cycle ? Math.min(PARTS, index?.items?.length) : 1) ||
  !validTime(s.last?.at, finished)
)
  problems.push('Нет ожидаемого количества свежих частей')
if (!orderData || !validTime(s.last?.quotes, finished)) problems.push('Заявки отсутствуют или устарели')
if (samples.length < 3) problems.push('Недостаточно реальных лотов')
if (!problems.length && !blockedUntil) {
  try {
    history ??= (await read(net, catalog)).history
    for (const sample of samples) {
      const q = orderData.items.find((x) => x.market_hash_name === sample.name)
      if (q)
        sample.byName = {
          priceKop: parseAmount(q.price),
          volume: q.volume,
          sourceUTC: iso(orderData.time * 1000)
        }
      const code = history[sample.name]
      const stats = sales(await read(net, 'v2/full-history/' + code), code)
      sample.history = {
        code,
        sourceUTC: iso(stats.statsAt),
        sales7d: stats.sales,
        fresh: validTime(stats.statsAt, Date.now(), 10800000)
      }
    }
  } catch (e) {
    problems.push(e.message)
  }
}
console.log(
  JSON.stringify(
    {
      started: iso(started),
      finished: iso(finished),
      elapsedMs: finished - started,
      tasks,
      requests: end,
      parts: [...indexes.values()],
      positions: positions.size,
      orderFields: orderData ? [...new Set(Object.values(orderData.items).flatMap(Object.keys))] : [],
      orderCount: orderData ? Object.keys(orderData.items).length : 0,
      historyEntries: Object.keys(history || {}).length,
      status: s.status,
      errors: s.failed,
      counts: s.last,
      found: found.length,
      raw: raw.length,
      samples,
      scan: log.slice(0, end),
      extraChecks: log.slice(end),
      problems
    },
    null,
    2
  )
)
if (problems.length) process.exitCode = 1
