import assert from 'node:assert/strict'
import { storage, engine } from '../tgcloud/lib/run.js'
import { action } from '../tgcloud/lib/chat.js'
import { views } from '../tgcloud/lib/market.js'
const copy = structuredClone
export function memory() {
  const map = new Map()
  const check = (k, v) => {
    assert.match(k, /^[\w.:\-\/]{1,128}$/)
    assert.ok(Buffer.byteLength(JSON.stringify(v)) < 64000, 'Лимит KV')
    assert.deepEqual(JSON.parse(JSON.stringify(v)), v)
  }
  return {
    map,
    async get(k) {
      return copy(map.get(k) ?? null)
    },
    async getMany(keys) {
      assert.ok(keys.length <= 100)
      return Promise.all(keys.map((k) => this.get(k)))
    },
    async set(k, v) {
      check(k, v)
      map.set(k, copy(v))
      return true
    },
    async add(k, v) {
      if (map.has(k)) return false
      return this.set(k, v)
    },
    async compareAndSwap(k, a, b) {
      if (JSON.stringify(a) !== JSON.stringify(map.get(k))) return { ok: false, value: copy(map.get(k)) }
      check(k, b)
      map.set(k, copy(b))
      return { ok: true, value: copy(b) }
    }
  }
}
export const file = (i) => String(18000000000000 + i)
export const name = (i) => 'Series ' + i + ' Case'
export const row = (i, p = 30000) => [String(1000 + i), p, name(i), 10 + i, 0, 0, '']
export function lab(parts = [[row(0)]], partsPerRun = 12) {
  let t = 1800000000000
  const queue = [],
    calls = [],
    kv = memory(),
    now = () => t
  const filenames = parts.map((_, i) => file(i) + '.json')
  const manifest = {
    time: t / 1000 - 1,
    currency: 'RUB',
    success: true,
    format: ['id', 'price', 'market_hash_name', 'classid', 'instanceid', 'real_instance', 'phase'],
    items: filenames
  }
  const orders = { success: true, time: t / 1000 - 1, currency: 'RUB', items: {} }
  const fixtures = {
    'full-export/RUB': manifest,
    'v2/prices/orders/RUB': orders,
    'v2/full-history/all': { history: {} }
  }
  for (const [i, rows] of parts.entries()) {
    fixtures['full-export/' + file(i)] = rows
    for (const [id, , n, c] of rows) {
      orders.items[c + '_0'] = { market_hash_name: n, buy_order: '400', volume: 2 }
      fixtures['v2/full-history/all'].history[n] = Number(id)
      fixtures['v2/full-history/' + id] = {
        time: t / 1000 - 60,
        data: { id: Number(id), sales7d: { RUB: 37 } }
      }
    }
  }
  const enqueue = async (task, input, opt) => {
    assert.equal(task, 'scan')
    queue.push({ input, delay: opt.delay })
  }
  const fetcher = async (url, opt) => {
    assert.equal(opt.method, 'GET')
    assert.equal(opt.redirect, 'error')
    const k = url.split('/api/')[1].slice(0, -5)
    calls.push(k)
    const v = fixtures[k]
    if (typeof v === 'function') return v(url)
    if (!v) throw Error('offline')
    if (typeof v === 'number') return { url, ok: false, status: v, headers: { get: () => null } }
    return { ok: true, url, json: async () => copy(v) }
  }
  const db = storage(kv, '7'),
    env = { now, enqueue, fetcher, db, partsPerRun }
  const worker = engine(env)
  const go = (cmd) => action({ db, now, worker }, cmd)
  const step = async () => {
    const job = queue.shift()
    assert.ok(job)
    t += job.delay * 1000
    await engine({ ...env, db: storage(kv, '7') }).run(job.input)
  }
  const flush = async () => {
    let n = 0
    while (queue.length) {
      assert.ok(n++ < 150, 'Зацикливание')
      await step()
    }
  }
  return {
    db,
    kv,
    worker,
    go,
    step,
    flush,
    now,
    env,
    calls,
    queue,
    parts,
    manifest,
    orders,
    fixtures,
    add: (ms) => {
      t += ms
    },
    results: async () => views(await db.get(), now())
  }
}
