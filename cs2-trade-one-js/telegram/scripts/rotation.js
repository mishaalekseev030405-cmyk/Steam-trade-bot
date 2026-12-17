// Последовательные ручные проверки до объёма одного оборота. Только по явной команде.
import { setTimeout as wait } from 'node:timers/promises'
import { engine, storage, PARTS } from '../tgcloud/lib/run.js'
import { memory } from '../tests/lab.js'
import { manifest, pathFor, MAX_BYTES } from '../tgcloud/lib/market.js'
const db = storage(memory(), 'test'),
  queue = [],
  windows = [],
  snapshots = new Map(),
  positions = new Set()
let previous = 0,
  calls = 0,
  target = 0,
  stopped = false,
  volume = 0
async function fetcher(url, options) {
  await wait(Math.max(0, previous + 350 - Date.now()))
  previous = Date.now()
  if (stopped) throw Error('Замер остановлен')
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(20000) })
  calls++
  if (res.status === 429 || res.headers.has('retry-after')) stopped = true
  if (!res.ok || res.url !== url) return res
  const buffer = await res.arrayBuffer()
  if (buffer.byteLength > MAX_BYTES) throw Error('Превышен размер')
  volume += buffer.byteLength
  const data = JSON.parse(new TextDecoder().decode(buffer))
  if (url === pathFor(manifest)) {
    if (!target) target = data.items.length
    if (!snapshots.has(data.time)) snapshots.set(data.time, { total: data.items.length, read: [] })
    current = data
  } else if (url.includes('/full-export/')) {
    const position = current.items.indexOf(url.split('/').pop()) + 1
    positions.add(position)
    snapshots.get(current.time).read.push(position)
  }
  return { ok: true, url, headers: res.headers, json: async () => data }
}
let current
await db.init()
const start = Date.now()
for (let n = 0; n < 12 && !stopped; n++) {
  const t = Date.now(),
    s = await db.get()
  const partsPerRun = target
    ? Math.min(PARTS, target - windows.reduce((sum, w) => sum + w.read, 0))
    : PARTS
  const env = {
    db,
    now: Date.now,
    fetcher,
    enqueue: async (_, input, options) => queue.push({ input, delay: options.delay }),
    partsPerRun
  }
  if (!(await engine(env).start('manual'))) break
  let tasks = 0
  while (queue.length && !stopped && tasks++ < 100) {
    const { input, delay } = queue.shift()
    await wait(delay * 1000)
    await engine(env).run(input)
  }
  const b = await db.get()
  windows.push({
    number: n + 1,
    ms: Date.now() - t,
    tasks,
    rows: b.checked - s.checked,
    read: b.last?.parts,
    status: b.status,
    errors: b.last?.errors
  })
  console.error(JSON.stringify(windows.at(-1)))
  if (!target || b.checked === s.checked || b.elapsed || !b.last || queue.length) break
}
const s = await db.get()
console.log(
  JSON.stringify(
    {
      started: new Date(start),
      finished: new Date(),
      durationMs: Date.now() - start,
      calls,
      volume,
      positions: positions.size,
      initialParts: target,
      read: s.checked,
      missed: s.missed,
      completeSnapshots: s.rounds,
      turnMs: s.elapsed,
      windows,
      snapshots: Object.fromEntries(snapshots)
    },
    null,
    2
  )
)
if (!s.elapsed || stopped) process.exitCode = 1
