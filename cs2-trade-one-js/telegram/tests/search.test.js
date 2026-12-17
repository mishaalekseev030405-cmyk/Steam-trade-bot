import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { storage, engine } from '../tgcloud/lib/run.js'
import { allowed, action } from '../tgcloud/lib/chat.js'
import { views, read } from '../tgcloud/lib/market.js'
const copy = structuredClone
const firstName = 'Prisma Case',
  lastName = 'Clutch Case'
function demo() {
  const pages = new Map()
  let store = null,
    t = 123000
  const kv = {
    async set(k, v) {
      pages.set(k, copy(v))
      return true
    },
    async get(k) {
      return k.includes('/page/') || k.includes('/sales/') ? copy(pages.get(k) ?? null) : copy(store)
    },
    async add(_, b) {
      if (store) return false
      store = copy(b)
      return true
    },
    async compareAndSwap(_, a, b) {
      if (JSON.stringify(a) !== JSON.stringify(store)) return { ok: false }
      assert.ok(Buffer.byteLength(JSON.stringify(b)) < 65536)
      store = copy(b)
      return { ok: true }
    }
  }
  const fixtures = {
    'full-export/RUB': {
      success: true,
      time: 121,
      currency: 'RUB',
      format: ['id', 'price', 'market_hash_name', 'classid', 'instanceid', 'real_instance'],
      items: ['12345678901234.json', '12345678901235.json']
    },
    'full-export/12345678901234': [[24, 30000, lastName, 19, 0, 0]],
    'full-export/12345678901235': [[23, 30000, firstName, 15, 0, 0]],
    'v2/prices/orders/RUB': {
      success: true,
      time: 122,
      currency: 'RUB',
      items: {
        '15_0': { market_hash_name: firstName, buy_order: '400', volume: 1 },
        '19_0': { market_hash_name: lastName, buy_order: '400', volume: 1 }
      }
    },
    'v2/full-history/all': { history: { [firstName]: 39, [lastName]: 12 } },
    'v2/full-history/39': { time: 100, data: { id: 39, sales7d: { RUB: 37 } } },
    'v2/full-history/12': { time: 100, data: { id: 12, sales7d: { RUB: 42 } } }
  }
  const db = storage(kv, '7'),
    now = () => t,
    queue = [],
    calls = []
  const enqueue = async (name, input) => {
    assert.equal(name, 'scan')
    queue.push(input)
  }
  const fetcher = async (url, opt) => {
    assert.equal(opt.method, 'GET')
    const path = url.split('/api/')[1].slice(0, -5)
    calls.push(path)
    const f = fixtures[path]
    if (f === 429) return { url, ok: false, status: 429, headers: { get: () => '600' } }
    if (!f) throw Error('offline')
    return { url, ok: true, json: async () => copy(f) }
  }
  const env = { db, now, enqueue, fetcher, partsPerRun: 1 }
  const worker = engine(env)
  const go = (cmd) => action({ db, now, worker }, cmd)
  const flush = async () => {
    let n = 0
    while (queue.length) {
      assert.ok(n++ < 40)
      await engine(env).run(queue.shift())
    }
  }
  return {
    go,
    worker,
    db,
    flush,
    queue,
    calls,
    fixtures,
    add: (ms) => (t += ms),
    results: async () => views(await db.get(), t)
  }
}
test('Только владелец, только личный чат', () => {
  const from = { id: 7 },
    chat = { id: 7, type: 'private' }
  assert.ok(allowed('7', from, chat))
  for (const a of [
    ['', from, chat],
    ['8', from, chat],
    ['7', from, { id: 7, type: 'group' }],
    ['7', { id: 8 }, chat]
  ])
    assert.equal(allowed(...a), false)
})
test('До первого /start расписание не делает запросов', async () => {
  const r = demo()
  await r.worker.run({})
  assert.equal(r.calls.length + r.queue.length, 0)
})
test('Две части, 30 имён, перестановка списков не нужна', async () => {
  const r = demo()
  await r.go('/start')
  const names = [firstName, ...Array.from({ length: 28 }, (_, i) => 'X' + i + ' Case'), lastName]
  await r.db.change((s) => {
    s.watch = names
    s.scope = 'watch'
    return true
  })
  await r.flush()
  assert.equal((await r.results()).found[0].name, lastName)
  await r.worker.run({})
  await r.flush()
  assert.deepEqual(
    (await r.results()).found.map((l) => l.name),
    [lastName, firstName]
  )
})
test('Три части, перестановка, состояние хранится между запусками', async () => {
  const r = demo()
  r.fixtures['full-export/RUB'].items.unshift('12345678901236.json')
  r.fixtures['full-export/12345678901236'] = []
  await r.go('/start')
  await r.flush()
  r.fixtures['full-export/RUB'].items.splice(1, 2, '12345678901235.json', '12345678901234.json')
  for (let i = 0; i < 2; i++) {
    r.add(61000)
    await r.worker.run()
    await r.flush()
  }
  assert.equal((await r.results()).found.length, 2)
})
test('300 → 400, комиссия 40, прибыль 60, доходность 20%', async () => {
  const r = demo()
  await r.go('/start')
  await r.flush()
  const x = (await r.results()).found[0]
  assert.deepEqual([x.fee, x.profit, x.roi], [4000, 6000, 20])
  assert.match((await r.go('item:24:found:0')).text, /60 ₽/)
})
test('300 → 380 отсеивается', async () => {
  const r = demo()
  r.fixtures['v2/prices/orders/RUB'].items['19_0'].buy_order = 380
  await r.go('/start')
  await r.flush()
  assert.equal((await r.results()).found.length, 0)
})
test('Пропажа при повторной проверке', async () => {
  const r = demo()
  await r.go('/start')
  await r.flush()
  r.fixtures['full-export/12345678901234'] = []
  await r.go('again:24')
  await r.flush()
  assert.equal((await r.results()).found.length, 0)
  assert.match((await r.go('status')).text, /не подтверждён/)
})
test('Пауза, отложенная задача и повтор /start', async () => {
  const r = demo()
  await r.go('/start')
  await r.go('pause')
  await r.go('/start')
  await r.flush()
  await r.worker.run()
  assert.equal(r.calls.length + r.queue.length, 0)
  await r.go('scan')
  await r.flush()
  assert.equal((await r.db.get()).on, false)
  assert.ok(r.calls.length)
})
test('Нет точного ключа или заявки — нет доходности', async () => {
  const r = demo()
  r.fixtures['v2/prices/orders/RUB'].items = { [lastName]: { price: 400 } }
  await r.go('/start')
  await r.flush()
  const q = await r.results()
  assert.equal(q.raw.length, 1)
  assert.equal(q.found.length, 0)
})
test('При сбое чтения заявок доступны только лоты', async () => {
  const r = demo()
  delete r.fixtures['v2/prices/orders/RUB']
  await r.go('/start')
  await r.flush()
  assert.equal((await r.results()).raw.length, 1)
  assert.match((await r.go('status')).text, /Заявки •/)
})
test('Изменение порогов обновляет состояние и не пропускает неверные суммы', async () => {
  const r = demo()
  await r.go('/start')
  await r.flush()
  await r.go('/set profit 60,01')
  await r.go('/set min 501')
  assert.equal((await r.db.get()).f.min, 5000)
  assert.equal((await r.db.get()).f.profit, 6001)
  await r.go('scan')
  await r.flush()
  assert.equal((await r.results()).found.length, 0)
})
test('Истёкшие результаты убираются автоматически при чтении', async () => {
  const r = demo()
  await r.go('/start')
  await r.flush()
  r.add(300001)
  assert.equal((await r.results()).found.length, 0)
})
test('Один фоновый запуск при конкуренции, повтор события безопасен', async () => {
  const r = demo()
  await r.go('/start')
  await r.flush()
  await Promise.all([r.worker.run(), r.worker.run()])
  assert.equal(r.queue.length, 1)
  const job = r.queue.shift()
  await Promise.all([r.worker.run(job), r.worker.run(job)])
  assert.equal(r.queue.length, 1)
  await r.flush()
  assert.equal((await r.db.get()).checked, 2)
})
test('После 429 отложить запросы', async () => {
  const r = demo()
  r.fixtures['full-export/RUB'] = 429
  await r.go('/start')
  await r.flush()
  await r.worker.run()
  assert.equal(r.queue.length, 0)
  assert.equal((await r.db.get()).wait, 723000)
})
test('Список хранится, пустой режим недоступен', async () => {
  const r = demo()
  await r.go('/start')
  await r.go('scope:watch')
  assert.equal((await r.db.get()).scope, 'all')
  await r.go('/add Prisma Case')
  await r.go('scope:watch')
  assert.equal((await r.db.get()).scope, 'watch')
  await r.go('/del 1')
  assert.equal((await r.db.get()).on, false)
})
test('Закрытые, большие и посторонние маршруты отклонены', async () => {
  for (const path of [
    'v2/buy',
    'v2/prices/class_instance/RUB',
    'https://example.com',
    'full-export/../buy'
  ])
    await assert.rejects(read(null, path), /отклонён/)
})
test('В фоне нет отправки и редактирования сообщений, период пять минут', () => {
  for (const file of ['tasks/scan', 'lib/market', 'lib/run', 'lib/platform'])
    assert.doesNotMatch(readFileSync('tgcloud/' + file + '.js', 'utf8'), /sendMessage|editMessage|api\./)
  assert.equal(JSON.parse(readFileSync('tgcloud.jsonc')).schedules['market-scan'].cron, '*/5 * * * *')
})
test('Повторная доставка расписания не сдвигает часть', async () => {
  const r = demo()
  await r.go('/start')
  await r.flush()
  await r.worker.run()
  await r.flush()
  await r.worker.run()
  assert.equal(r.queue.length, 0)
})
test('Если нет соединения, сохраняется текущий номер файла', async () => {
  const r = demo()
  delete r.fixtures['full-export/RUB']
  await r.go('/start')
  await r.flush()
  assert.equal((await r.db.get()).next, 0)
  assert.equal((await r.db.get()).last, null)
})
