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
const control = (body, re) => {
  const b = body.reply_markup.inline_keyboard.flat().find((x) => re.test(x.text))
  assert.ok(b?.callback_data, re + ' в ' + body.text)
  assert.ok(Buffer.byteLength(b.callback_data) <= 64)
  return b.callback_data
}
test('Пустая выдача показывает статус запроса, реальную причину и действие владельца', async () => {
  const r = fixture(3)
  r.orders.items = [{ price: 415, volume: 2, market_hash_name: name(0) }]
  for (let i = 0; i < 3; i++) r.fixtures['v2/full-history/' + (1000 + i)] = history(r, 1000 + i, 405)
  r.fixtures['v2/full-history/1002'] = history(r, 1002, 490, 8)
  await cycle(r, 0)
  const found = await r.go('found')
  assert.match(found.text, /Площадка не подтверждает заявку на конкретный вариант/)
  control(found, /Проверить сейчас/)
  const page = await r.go('history')
  control(page, /Проверить сейчас/)
  assert.match(page.text, /порог/i)
  const status = await r.go('status')
  for (const re of [
    /1\/1/,
    /Разных имён · 3/,
    /Оценено имён · 2/,
    /Осталось проверить · 0/,
    /Без расчёта · 1/,
    /Свежих вариантов · 0/
  ])
    assert.match(status.text, re)
  const stats = await r.go(control(status, /Подробности/))
  for (const re of [
    /Запросов истории · 3/,
    /Из кэша · 0/,
    /Разновидностей · 3/,
    /Повторов · 0/,
    /Ниже порога · 2/
  ])
    assert.match(stats.text, re)
  const home = await r.go('home')
  assert.match(home.text, /1\/1/)
  assert.ok(home.text.length < 495)
})
test('Ближайшие примеры остаются в лотах вне дешёвых 30. Учитывается нехватка по обоим порогам', async () => {
  const r = fixture(45)
  for (let i = 0; i < 45; i++) {
    const p = i >= 41 ? 30000 : 5100
    r.parts[0][i][1] = p
    r.fixtures['v2/full-history/' + (1000 + i)] = history(r, 1000 + i, i >= 41 ? 405 : 53)
  }
  await cycle(r, 0)
  const v = await r.results()
  assert.equal(v.raw.length, 30)
  assert.equal(v.history.length, 0)
  const page = await r.go('raw')
  assert.equal(
    page.reply_markup.inline_keyboard.flat().filter((b) => b.text.includes('не хватило')).length,
    3
  )
  const item = await r.go(control(page, /Series 41/))
  assert.match(item.text, /Не хватило 3,73 ₽/i)
  assert.match(item.text, /Сверьте ID 1041/)
  assert.match(item.text, /Покупатель не подтверждён/)
  await r.go('/set roi 20')
  assert.match((await r.go('item:1041:raw:0:30000')).text, /Не хватило 13,73 ₽/i)
})
test('Смена области и типа пересчитывает сохранённые результаты. Срок и конкуренты указаны явно', async () => {
  const r = fixture(2)
  await cycle(r, 0)
  await r.go('/add ' + name(0))
  await r.go('scope:watch')
  assert.deepEqual(
    (await r.results()).history.map((l) => l.id),
    ['1000']
  )
  await r.go('kind:case')
  const card = await r.go('item:1000:history:0:30000')
  assert.match(card.text, /Возраст истории/)
  assert.match(card.text, /просмотренных частях/)
  assert.match(card.text, /Сверьте ID 1000/)
})
test('Перепроверка отзывает прежний результат при запрете источника, подмене файла и сбое истории', async () => {
  for (const why of ['wait', 'source', 'history']) {
    const r = fixture(1)
    r.manifest.format.push('source')
    r.parts[0][0].push('STEAM')
    await cycle(r, 0)
    assert.equal((await r.results()).history.length, 1)
    if (why === 'wait')
      await r.db.change((s) => {
        s.wait = r.now() + 30000
        return true
      })
    if (why === 'source') r.parts[0][0][7] = 'ALFASKIN'
    if (why === 'history') {
      await r.db.history('1000', { version: 0 })
      r.fixtures['v2/full-history/1000'] = 500
    }
    await r.go('again:1000:30000')
    await r.flush()
    assert.equal((await r.results()).history.length, 0, why)
    assert.match((await r.go('status')).text, /не подтверждён|недоступ|изменил/i)
  }
})
test('Пул, превышающий раннюю отсечку, не теряет поздний ID с незаметным по имени снижением', async () => {
  const r = fixture(260)
  r.manifest.format.push('old_price')
  for (const x of r.parts[0]) x.push(30000)
  r.parts[0][259][7] = 46000
  await cycle(r, 0)
  assert.ok(requests(r).some((x) => x.endsWith('/1259')))
})
test('Одинаковая версия с изменённым составом не закрывает полный снимок', async () => {
  const r = lab([[row(0)], [row(1)]], 1)
  await r.go('/start')
  await r.flush()
  r.manifest.items[0] = '12345678901234.json'
  r.fixtures['full-export/12345678901234'] = [row(0)]
  await r.go('scan')
  await r.flush()
  const state = await r.db.get()
  assert.equal(state.rounds, 0)
  assert.equal(state.coverage.seen.length, 1)
})
test('Просроченная страница, исчерпание KV и предел времени отмечаются отдельно от пустого рынка', async () => {
  for (const reason of ['KV', 'времени', 'устарела']) {
    const r = fixture(2)
    await r.go('/start')
    await r.step()
    if (reason === 'KV')
      await r.db.change((s) => {
        s.budget.kv = 1449
        return true
      })
    else if (reason === 'времени')
      await r.db.change((s) => {
        s.job.row.started = r.now() - 261000
        return true
      })
    else for (const k of r.kv.map.keys()) if (k.includes('-pool-')) r.kv.map.delete(k)
    await r.flush()
    assert.match((await r.go('history')).text, new RegExp(reason, 'i'))
    assert.equal(requests(r).length, 0)
  }
})
test('Второй ID вне диапазона с другой ценой отзывает первую оценку даже за пределами raw', async () => {
  const parts = [[...Array.from({ length: 45 }, (_, i) => row(i, 5000)), row(99)], [row(99, 80000)]]
  const r = lab(parts)
  r.orders.items = []
  r.fixtures['v2/full-history/1099'] = history(r, 1099)
  await cycle(r, 0)
  assert.equal((await r.results()).history.length, 0)
  assert.equal((await r.db.get()).last.conflicts, 1)
})
test('У владельца есть доступ к большой очереди приоритетов из личного чата', async () => {
  const r = fixture(120)
  await r.db.init()
  for (let i = 0; i < 95; i++) await r.go('/add ' + name(i))
  assert.equal((await r.db.get()).watch.length, 95)
  await r.go('scope:watch')
  const a = await cycle(r, 0)
  assert.equal(a.names, 95)
  assert.equal(a.historyGET, 60)
  const b = await cycle(r, 1)
  assert.equal(b.historyGET, 35)
  assert.equal(b.checked, 95)
})
test('Повторная доставка после 429 не обнуляет квоту. Долгий Retry-After уважает ручная проверка', async () => {
  const r = fixture(5)
  r.fixtures['v2/full-history/1000'] = (url) => ({
    url,
    status: 429,
    ok: false,
    headers: { get: () => '460' }
  })
  await cycle(r, 0)
  const s = await r.db.get()
  assert.equal(s.last.historyRequests, 1)
  assert.ok(s.wait >= r.now() + 460000)
  await r.go('scan')
  await r.worker.run()
  assert.equal(r.queue.length, 0)
  assert.match((await r.go('history')).text, /429|ограничение/i)
})
test('Отказ KV с паузой источника блокирует новое задание до разрешённого времени', async () => {
  const r = fixture(1)
  r.kv.getMany = async () => {
    throw Object.assign(Error('quota'), { parameters: { retry_after: 30 } })
  }
  await cycle(r, 0)
  assert.ok((await r.db.get()).wait >= r.now() + 30000)
  assert.match((await r.go('status')).text, /Ограничение KV/)
})
test('Замер не суммирует имена, позиции и файлы при повторах. Смена состава разделяет снимки', async () => {
  const { Audit } = await import('../scripts/audit.js')
  const a = new Audit()
  const filenames = ['111111111111.json', '222222222222.json', '333333333333.json']
  const m = (n, items) => ({ time: n, items })
  const read = (n, items, k) => a.read(m(n, items), k)
  read(22, filenames, filenames[0])
  read(22, filenames, filenames[0])
  read(22, [...filenames].reverse(), filenames[0])
  read(22, filenames, filenames[1])
  read(22, filenames.slice(1), filenames[2])
  read(23, filenames, filenames[2])
  a.assess({ name: 'one', key: '1_0', diff: 30 })
  a.assess({ name: 'one', key: '1_0', diff: 30 })
  a.assess({ name: 'two', key: '2_0', diff: null })
  const first = a.report()
  assert.deepEqual([first.positions, first.completeSnapshots, first.snapshots.length], [3, 0, 3])
  assert.deepEqual([first.checkedNames, first.pricedNames, first.uniqueVariants], [2, 1, 2])
  read(22, filenames, filenames[2])
  assert.equal(a.report().completeSnapshots, 1)
  assert.throws(() => read(22, filenames, '999999999999.json'))
})
test('Разные ревизии при том же времени и тех же файлах остаются разными снимками', async () => {
  const r = lab([[row(0)], [row(1)]], 1)
  r.manifest.version = 1
  await cycle(r, 0)
  r.manifest.version = 2
  await r.go('scan')
  await r.flush()
  assert.equal((await r.db.get()).rounds, 0)
  assert.equal((await r.db.get()).coverage.seen.length, 1)
})
test('Старое хранилище без getMany возвращает страницы и пропуски в исходном порядке', async () => {
  const r = fixture(1)
  delete r.kv.getMany
  const db = storage(r.kv, '7')
  await db.page('first', [1])
  await db.page('second', [2])
  assert.deepEqual(await db.readPages(['second', 'lost', 'first']), [[2], null, [1]])
})
test('Если нет ID истории, запросы тратятся только на подтверждённые имена', async () => {
  const r = fixture(2)
  delete r.fixtures['v2/full-history/all'].history[name(0)]
  const { checked, assessed } = await cycle(r, 0)
  assert.equal(checked, 1)
  assert.equal(assessed, 1)
  assert.deepEqual(requests(r), ['v2/full-history/1001'])
  assert.equal((await r.db.get()).last.reasons['Нет ID истории'], 1)
})
test('Истечение цены до загрузки справочника или во время запроса истории исключает оценку', async () => {
  for (const late of [false, true]) {
    const r = fixture(1)
    r.manifest.time = r.now() / 1000 - (late ? 296 : 298)
    const source = r.env.fetcher
    r.env.fetcher = async (url, opts) => {
      const result = await source(url, opts)
      if (url.endsWith('full-history/1000.json')) r.add(1500)
      return result
    }
    await r.go('/start')
    await r.flush()
    const { last } = await r.db.get()
    assert.equal(requests(r).length, Number(late))
    assert.equal(last.reasons['Лот устарел в очереди'], 1)
    assert.equal(last.assessed, 0)
    assert.equal((await r.results()).history.length, 0)
  }
})
test('У третьего предложения сохранился ID. Изменение его цены в новой части требует проверки', async () => {
  const copy = (id, price) => [id, ...row(0, price).slice(1)]
  const r = lab([[row(0), copy('8001', 39000), copy('8002', 40000)], [copy('8002', 10000)]])
  r.orders.items = []
  r.fixtures['v2/full-history/all'].history[name(0)] = 1000
  r.fixtures['v2/full-history/1000'] = history(r, 1000)
  await cycle(r, 0)
  assert.equal((await r.db.get()).last.conflicts, 1)
  assert.ok(!(await r.results()).history.some((q) => q.id === '8002'))
})
test('Совпадение только по точной заявке не дублируется среди оценок по истории', async () => {
  const r = lab()
  await cycle(r, 0)
  assert.equal((await r.results()).found.length, 1)
  assert.equal((await r.results()).history.length, 0)
  assert.match((await r.go('history')).text, /Нет совпадений по заданным порогам/)
})
test('Очередь перепроверки снимает только выбранную оценку, если площадка ответила 429', async () => {
  const r = fixture(2)
  await cycle(r, 0)
  await r.go('scan')
  await r.go('again:1000:30000')
  assert.equal((await r.db.get()).request.id, '1000')
  r.fixtures['full-export/RUB'] = 429
  await r.flush()
  const s = await r.db.get()
  assert.equal(s.request, null)
  assert.ok(s.wait > r.now())
  assert.deepEqual(
    s.lots.map((x) => x.id),
    ['1001']
  )
  assert.match((await r.go('status')).text, /ограничение источника/i)
})
test('Если страница перепроверки исчезла, прежняя цена снимается и владелец видит причину', async () => {
  const r = fixture(2)
  await cycle(r, 0)
  await r.go('again:1000:30000')
  await r.step()
  const active = (await r.db.get()).job
  assert.equal(active.target.id, '1000')
  const ref = active.blocks[0].ref
  assert.ok(r.kv.map.delete('cs2:v2:7/page/' + ref.key + '-0'))
  await r.flush()
  const s = await r.db.get()
  assert.deepEqual(
    s.lots.map((x) => x.id),
    ['1001']
  )
  assert.match((await r.go('status')).text, /очередь статистики устарела/i)
})
