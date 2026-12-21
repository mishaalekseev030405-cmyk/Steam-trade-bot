// Только локальный диагностический запуск. Те же GET и та же очередь, что в боте.
// Два последовательных пятиминутных окна по умолчанию. --full до оборота или 12 окон.
import { setTimeout as wait } from 'node:timers/promises'
import { writeFileSync, renameSync } from 'node:fs'
import { engine, storage, PARTS } from '../tgcloud/lib/run.js'
import { memory } from '../tests/lab.js'
import { Audit } from './audit.js'
import { inspectIndex, manifest, pathFor, validTime, views, MAX_BYTES } from '../tgcloud/lib/market.js'
const maximum = process.argv.includes('--full') ? 12 : 2
const offset = Number(process.argv.find((arg) => arg.startsWith('--offset='))?.split('=')[1] || 0)
if (!Number.isSafeInteger(offset) || offset < 0 || offset > 511)
  throw Error('Нужен номер позиции от 0 до 511')
const db = storage(memory(), 'test'),
  queue = [],
  windows = [],
  audit = new Audit()
const started = Date.now(),
  iso = (ms) => new Date(ms).toISOString()
let previous = 0,
  calls = 0,
  target = 0,
  stopped = '',
  volume = 0,
  index,
  local,
  rows = 0,
  files = 0,
  histories = 0
async function fetcher(url, options) {
  if (stopped) throw Error('Замер остановлен')
  await wait(Math.max(0, previous + 350 - Date.now()))
  previous = Date.now()
  calls++
  if (/\/full-history\/\d+\.json$/.test(url)) histories++
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(20000) })
  if (res.status === 429 || res.headers.has('retry-after'))
    stopped = 'HTTP ' + res.status + ' • ограничение источника'
  if (!res.ok || res.redirected || res.url !== url) return res
  const buf = await res.arrayBuffer()
  volume += buf.byteLength
  if (buf.byteLength > MAX_BYTES) {
    stopped = 'Лимит ответа'
    throw Error(stopped)
  }
  const data = JSON.parse(new TextDecoder().decode(buf))
  if (url === pathFor(manifest)) {
    if (!validTime(inspectIndex(data), Date.now())) stopped = 'Манифест устарел'
    index = data
    if (!target) target = data.items.length
  } else if (
    url.includes('/full-export/') &&
    Array.isArray(data) &&
    validTime(index.time * 1000, Date.now())
  ) {
    const file = url.split('/').pop()
    for (const a of [local, audit]) a.read(index, file)
    rows += data.length
    files++
  }
  return { ok: true, url, headers: res.headers, json: async () => data }
}
function save() {
  const end = Date.now()
  const report = {
    version: '2.2.0',
    realMarket: true,
    execution: 'local-node-queue',
    started: iso(started),
    finished: iso(end),
    durationMs: end - started,
    calls,
    historyRequests: histories,
    bytes: volume,
    rows,
    parts: files,
    initialParts: target,
    offset,
    ...audit.report(),
    windows,
    partial: audit.report().completeSnapshots === 0,
    stop:
      stopped || (target && files >= target ? 'Объём начального снимка' : 'Лимит окон локального замера')
  }
  const json = JSON.stringify(report, null, 2) + '\n'
  writeFileSync('results/rotation.json.tmp', json)
  renameSync('results/rotation.json.tmp', 'results/rotation.json')
  return json
}
await db.init()
if (offset)
  await db.change((s) => {
    s.next = offset
    return true
  })
for (let n = 0; n < maximum && !stopped; n++) {
  await wait(Math.max(0, started + 300000 * n - Date.now()))
  const t = Date.now(),
    before = { calls, files, rows, volume, histories }
  local = new Audit()
  const env = {
    db,
    now: Date.now,
    fetcher,
    enqueue: async (_, input, options) => queue.push({ input, delay: options.delay }),
    partsPerRun: target ? Math.min(PARTS, target - files) : PARTS,
    onAssess: (e) => {
      local.assess(e)
      audit.assess(e)
    }
  }
  let tasks = 0
  if (!(await engine(env).start('manual'))) {
    stopped = 'Занято или действует ограничение'
    break
  }
  while (queue.length && !stopped) {
    if (tasks >= 100 || Date.now() - t > 270000) {
      stopped = 'Лимит времени или задач'
      break
    }
    const { input, delay } = queue.shift()
    await wait(delay * 1000)
    await engine(env).run(input)
    tasks++
  }
  const b = await db.get(),
    r = b.job?.row || b.last
  const metrics = local.report(),
    v = views(b, Date.now())
  const entry = {
    number: n + 1,
    started: iso(t),
    durationMs: Date.now() - t,
    tasks,
    calls: calls - before.calls,
    historyRequests: histories - before.histories,
    bytes: volume - before.volume,
    rows: rows - before.rows,
    parts: files - before.files,
    uniqueNames: r?.uniqueNames,
    checkedNames: metrics.checkedNames,
    pricedNames: metrics.pricedNames,
    uniqueVariants: metrics.uniqueVariants,
    cacheHits: r?.cacheHits,
    retries: r?.retries,
    estimates: v.history.length,
    exact: v.found.length,
    errors: [...new Set([b.failed, ...(r?.errors || [])].filter(Boolean))],
    status: b.status,
    checkedToDate: audit.checked.size,
    pricedToDate: audit.priced.size
  }
  if (!stopped) {
    if (!entry.parts || !entry.checkedNames) stopped = 'Недостаточно данных'
    else if (
      entry.calls > 96 ||
      entry.historyRequests > 60 ||
      entry.checkedNames !== r.stats ||
      entry.pricedNames !== r.assessed
    )
      stopped = 'Контроль счётчиков не прошёл'
    else if (r.incomplete || entry.errors.length) stopped = r.incomplete || 'Ошибки при чтении'
  }
  windows.push(entry)
  save()
  console.error(JSON.stringify(entry))
  if (!target || files >= target) break
}
console.log(save())
if (stopped) process.exitCode = 1
