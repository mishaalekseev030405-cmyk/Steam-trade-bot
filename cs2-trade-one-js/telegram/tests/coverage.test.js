import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, row, name } from './lab.js'
import { fixture, cycle, cached, requests, history } from '../scripts/benchmark.js'
import { engine, storage } from '../tgcloud/lib/run.js'
for (const warm of [0, 60])
  test('120 имён. Первоначально в кэше ' + warm + ', до 60 новых запросов', async () => {
    const r = fixture(120, 3)
    for (let i = 0; i < warm; i++) await r.db.history(String(1000 + i), cached(r, i))
    const checked = new Set()
    r.env.onAssess = ({ name }) => checked.add(name)
    const c = await cycle(r, 0)
    assert.equal(c.historyGET, 60)
    assert.equal(c.fromCache, warm)
    assert.equal(c.assessed, 60 + warm)
    assert.equal(checked.size, 60 + warm)
    if (warm)
      assert.deepEqual([...checked].sort(), Array.from({ length: 120 }, (_, i) => name(i)).sort())
    assert.equal((await r.db.get()).last.historyRequests, 60)
    assert.match((await r.go('item:1000:history:0:30000')).text, /59,10 ₽/)
  })
test('600 имён за 10 циклов. Перезапуск обработчика и ротация трёх файлов, без повторных GET', async () => {
  const r = fixture(600, 3),
    touched = new Set()
  r.env.onAssess = (e) => touched.add(e.name)
  for (let i = 0; i < 10; i++) {
    const c = await cycle(r, i)
    assert.equal(c.historyGET, 60)
    assert.equal(c.checked, (i + 1) * 60)
    assert.equal(c.fromCache, 60 * i)
    assert.equal(new Set(requests(r)).size, 60 * (i + 1))
  }
  assert.equal(touched.size, 600)
  assert.ok(touched.has(name(599)))
})
test('Постоянные приоритеты, большой список, равные цены. Обычным остаётся хотя бы треть', async () => {
  const r = fixture(600, 3)
  await r.db.init()
  await r.db.change((s) => {
    s.watch = Array.from({ length: 95 }, (_, i) => name(i))
    return true
  })
  r.manifest.format.push('old_price')
  for (const part of r.parts) for (const l of part) l.push(+l[0] >= 1095 && +l[0] < 1295 ? 50000 : 30000)
  const watched = new Set(),
    normal = new Set()
  for (let n = 0; n < 5; n++) {
    const c = await cycle(r, n)
    const ids = c.ids.map((k) => +k.split('/').pop() - 1000)
    assert.equal(ids.length, 60)
    assert.ok(ids.filter((i) => i >= 295).length >= 20)
    ids.filter((i) => i < 95).forEach((i) => watched.add(i))
    ids.filter((i) => i >= 295).forEach((i) => normal.add(i))
    assert.ok(ids.some((i) => i >= 95 && i < 295))
  }
  assert.equal(watched.size, 95)
  assert.ok(normal.size >= 100)
})
test('После 200 дешёвых строк проверяются все разновидности имени и конкурент последней части', async () => {
  const parts = [Array.from({ length: 200 }, (_, i) => row(i, 5000)), [row(200)], []]
  parts[2].push(
    [...row(200)],
    ['9001', 30000, name(200), 9001, 0, 0, ''],
    ['9002', 38000, name(200), 210, 0, 0, '']
  )
  const r = lab(parts)
  r.orders.items = []
  r.fixtures['v2/full-history/all'].history[name(200)] = 1200
  r.fixtures['v2/full-history/1200'] = history(r, 1200)
  await r.db.init()
  await r.db.change((s) => {
    s.watch = [name(200)]
    return true
  })
  const findings = []
  r.env.onAssess = (x) => {
    if (x.name === name(200)) findings.push([x.id, x.diff])
  }
  await cycle(r, 0)
  assert.deepEqual(findings.sort(), [
    ['1200', 4199],
    ['9001', 5910]
  ])
  assert.equal(requests(r).filter((x) => x.endsWith('/1200')).length, 1)
  assert.equal((await r.results()).history[0].id, '9001')
  assert.match((await r.go('item:9001:history:0:30000')).text, /59,10 ₽/)
  r.parts[2][1][1] = 32000
  await r.go('again:9001:30000')
  await r.flush()
  assert.equal((await r.results()).history.length, 0)
  assert.match((await r.go('status')).text, /изменилась/)
})
test('Ошибки и повторы входят в общий лимит, одновременная команда и доставка не удваивают расход', async () => {
  const r = fixture(120)
  r.fixtures['v2/full-history/1000'] = 500
  await r.go('/start')
  const first = r.queue[0].input
  await Promise.all([r.go('scan'), r.worker.run({}), r.step()])
  await r.flush()
  const before = r.calls.length
  await r.worker.run(first)
  assert.equal(r.calls.length, before)
  const s = await r.db.get()
  assert.equal(requests(r).length, 60)
  assert.equal(s.last.historyRequests, 60)
  assert.equal(s.last.retries, 2)
  assert.equal(s.last.stats, 57)
  assert.ok(s.last.requests <= 96)
  await r.go('scan')
  await r.flush()
  assert.equal(requests(r).length, 60)
  assert.ok(r.calls.length <= 96)
})
test('Запись кэша проверяется по схеме, валюте, ID, имени и времени, чтение не меняет дату', async () => {
  const r = fixture(9)
  for (let i = 0; i < 9; i++) {
    const h = cached(r, i)
    Object.assign(
      h.series,
      [
        { schema: 1 },
        { currency: 'USD' },
        { id: '12' },
        { name: name(6) },
        { at: r.now() + 1 },
        { calculatedAt: r.now() - 3600001 },
        { calculatedAt: r.now() + 3000 },
        { median7: -200 },
        {}
      ][i]
    )
    await r.db.history(h.code, h)
  }
  const prev = await r.db.history('1008')
  const c = await cycle(r, 0)
  assert.equal(c.historyGET, 8)
  assert.equal(c.fromCache, 1)
  assert.deepEqual(prev, await r.db.history('1008'))
})
test('Состояние 2.1 сохраняет паузу, цены, скрытые ID, сортировку и список, старый билет отменён', async () => {
  const r = fixture(2)
  await r.go('/start')
  await r.db.change((s) => {
    delete s.job.schema
    s.on = false
    s.f.min = 7500
    s.watch = [name(1)]
    s.hidden = [['1000', 30000]]
    s.sort = 'roi'
    return true
  })
  await r.flush()
  const state = await r.db.get()
  assert.equal(state.job, null)
  assert.equal(state.on, false)
  assert.deepEqual(
    [state.f.min, state.watch, state.hidden, state.sort],
    [7500, [name(1)], [['1000', 30000]], 'roi']
  )
  assert.equal(r.calls.length, 0)
})
test('Прерванное задание 2.2 после перезапуска сохраняет остаток квоты и курсор', async () => {
  const r = fixture(120)
  await r.go('/start')
  while (requests(r).length < 9 && r.queue.length) await r.step()
  const orphan = r.queue.shift()
  r.add(91000)
  await engine({ ...r.env, db: storage(r.kv, '7') }).start('manual')
  await r.worker.run(orphan.input)
  await r.flush()
  assert.equal(requests(r).length, 60)
  assert.equal((await r.db.get()).last.historyRequests, 60)
  assert.equal(new Set(requests(r)).size, 60)
})
