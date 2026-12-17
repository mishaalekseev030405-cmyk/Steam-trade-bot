import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, row, file, name } from './lab.js'
import { engine, initial } from '../tgcloud/lib/run.js'
import {
  select,
  read,
  validTime,
  views,
  match,
  inspectIndex,
  sales,
  bytes,
  pathFor
} from '../tgcloud/lib/market.js'
import {
  evaluate,
  order,
  settings,
  defaults,
  classify,
  wearMatches,
  parseAmount
} from '../tgcloud/lib/rules.js'

test('Отказ после 300 → 380 равен 42 ₽. Комиссия округляется вверх, ROI сравнивается до округления', async () => {
  const r = lab()
  await r.go('/start')
  await r.flush()
  const l = (await r.results()).found[0],
    value = (patch, s = {}) => evaluate({ ...l, ...patch }, { ...defaults, ...s }, r.now())
  const p = value({ bid: 38000 })
  assert.equal(p.ok, false)
  assert.equal(p.profit, 4200)
  assert.equal(value({ bid: 40001 }).fee, 4001)
  const costs = value({}, { buyCost: 100, sellCost: 300 })
  assert.deepEqual([costs.cost, costs.net, costs.profit], [30100, 35700, 5600])
  const close = value({ bid: 36667, price: 30001 }, { profit: 0 })
  assert.equal(close.profit, 2999)
  assert.equal(close.roi.toFixed(2), '10.00')
  assert.equal(close.ok, false)
  assert.ok(!value({}, { limit: 29999 }).ok)
  for (const patch of [
    { bidAt: r.now() + 1 },
    { volume: 0 },
    { key: '5_0' },
    { bidName: 'Souvenir ' + name(0) },
    { realInstance: '1' },
    { currency: 'USD' },
    { premium: true },
    { phase: '2' },
    { statsAt: r.now() - 10800001 },
    { tradableAt: r.now() + 1 },
    { sales: 19 }
  ]) {
    assert.equal(value(patch).ok, false)
  }
  const sorted = [
    { id: '4', profit: 2, sales: 2 },
    { id: '3', profit: 2, sales: 3 },
    { id: '2', profit: 2, sales: 3 },
    { id: '1', profit: 3, sales: 1 }
  ].sort(order)
  assert.deepEqual(
    sorted.map((x) => x.id),
    ['1', '2', '3', '4']
  )
})
test('Рубли и базисные пункты. Неверные значения, точные границы возраста и износа', () => {
  assert.equal(parseAmount('1,2'), 120)
  for (const val of ['-2', '1e2', undefined, '1.003', NaN, '99999999999999.99'])
    assert.throws(() => parseAmount(val))
  for (const [k, v] of [
    ['fee', '100'],
    ['min', '501'],
    ['max', '0'],
    ['ratio', '0.9'],
    ['sales', '1.2'],
    ['__proto__', 1]
  ])
    assert.throws(() => settings(defaults, k, v))
  for (const x of [
    'Karambit | Doppler (Factory New)',
    'AK-47 | Case Hardened (Minimal Wear)',
    'Sticker | Alpha',
    'Bad\n Case'
  ])
    assert.equal(classify(x), null)
  for (const [float, wear] of [
    [0, 'Factory New'],
    [0.07, 'Minimal Wear'],
    [0.15, 'Field-Tested'],
    [0.38, 'Well-Worn'],
    [0.45, 'Battle-Scarred']
  ])
    assert.equal(wearMatches({ float, name: 'AK-47 | Slate (' + wear + ')' }), true)
  assert.ok(validTime(1, 300001))
  assert.ok(!validTime(1, 300002))
  assert.ok(validTime(1, 10800001, 10800000))
  assert.ok(!validTime(1, 10800002, 10800000))
})
test('Фильтры игры, типа и имени, повторы ID, формат выгрузки и истории', () => {
  const r = lab(),
    s = initial(),
    format = r.manifest.format.concat('currency', 'appid', 'tradable_after')
  const m = { ...r.manifest, format }
  const a = [...row(0, 5000), 'RUB', 730],
    b = [...row(1, 50000), 'RUB', 730]
  const rows = [
    a,
    b,
    [...row(3), 'USD', 730],
    [...row(4), 'RUB', 440],
    [...row(5), 'RUB', 730, r.now() / 1000 + 5],
    row(8),
    row(8),
    null
  ]
  const result = select(rows, m, 0, s, r.now())
  assert.deepEqual(
    result.lots.map((l) => l.price),
    [5000, 50000]
  )
  assert.equal(result.bad, 3)
  for (const change of [
    { format: ['price'] },
    { items: ['../buy'] },
    { appid: 570 },
    { currency: 'USD' },
    { format: format.concat('id') },
    { time: 'bad' }
  ])
    assert.throws(() => inspectIndex({ ...m, ...change }))
  assert.throws(() => sales({ time: 100, data: { id: 5, sales7d: { RUB: 0 } } }, '7'))
  assert.throws(() => match([], { ...r.orders, time: r.now() / 1000 - 301 }, r.now()))
  const x = result.lots[0],
    v = { market_hash_name: x.name, classid: 10, instanceid: 0, buy_order: 600, volume: 2 }
  match([x], { ...r.orders, items: [v, v] }, r.now())
  assert.equal(x.bid, undefined)
  assert.equal(select([a, b], m, 0, { ...s, type: 'skin' }, r.now()).lots.length, 0)
  assert.equal(select([a, b], m, 0, { ...s, scope: 'watch', watch: [name(0)] }, r.now()).lots.length, 1)
})
test('Восстановление после потери продолжения и истечения блокировки, запоздалый билет', async () => {
  const r = lab()
  await r.go('/start')
  const expired = r.queue.shift()
  r.add(91000)
  await r.go('scan')
  await r.worker.run(expired.input)
  assert.equal(r.calls.length, 0)
  await r.flush()
  assert.equal((await r.results()).found.length, 1)
})
test('Невозможность создать задачу не оставляет вечной блокировки', async () => {
  const r = lab()
  await r.db.init()
  const bad = engine({
    ...r.env,
    enqueue: async () => {
      throw Error()
    }
  })
  assert.equal(await bad.start('manual'), false)
  assert.match((await r.db.get()).status, /Очередь/)
  await r.go('scan')
  await r.flush()
  assert.equal((await r.db.get()).checked, 1)
})
test('Одновременная кнопка и таймер. Остановка, смена порогов и ввод во время чтения', async () => {
  for (const cmd of ['pause', '/set profit 250', 'edit:min|0']) {
    const r = lab()
    await r.db.init()
    await Promise.all([r.go('scan'), r.worker.run({}), r.go('scan')])
    assert.equal(r.queue.length, 1)
    const job = r.queue.shift()
    let once = false
    const other = engine({
      ...r.env,
      fetcher: async (...a) => {
        if (!once) {
          once = true
          await r.go(cmd)
        }
        return r.env.fetcher(...a)
      }
    })
    await other.run(job.input)
    await r.flush()
    const s = await r.db.get()
    assert.equal(s.job, null)
    if (cmd.startsWith('edit')) {
      assert.equal(s.draft, 'min')
      assert.equal(s.checked, 1)
    } else {
      assert.equal(s.checked, 0)
      assert.equal(s.lots.length, 0)
    }
  }
})
test('Сбой одной части, изменение состава файлов и отсутствие ложной отметки полного обхода', async () => {
  const r = lab([[row(0)], [row(1)], [row(2)]])
  r.fixtures['full-export/' + file(0)] = 404
  await r.go('/start')
  await r.flush()
  const s = await r.db.get()
  assert.equal(s.missed, 1)
  assert.equal(s.rounds, 0)
  assert.equal(s.coverage.seen.length, 2)
  assert.match((await r.go('status')).text, /Частичная проверка/)
  r.manifest.items.shift()
  await r.go('scan')
  await r.flush()
  assert.equal((await r.db.get()).coverage.total, 2)
})
test('Публичные заявки подгружаются к лотам последней части. Статистика до конца списка из 30 имён', async () => {
  const r = lab([[row(0)], Array.from({ length: 29 }, (_, i) => row(i + 1, 5000 + i))])
  r.orders.items = Array.from({ length: 30 }, (_, i) => ({
    market_hash_name: name(i),
    price: 305,
    volume: 3
  }))
  await r.go('/start')
  await r.flush()
  const v = await r.results()
  assert.equal(v.raw.length, 30)
  assert.equal(v.found.length, 0)
  assert.ok(v.raw.every((x) => x.hint === 30500 && x.sales === 37))
  assert.ok(r.calls.filter((x) => x.includes('orders')).length <= 2)
})
test('Кэш продаж ограничен временем источника. Повреждение и 5xx не скрывают лоты', async () => {
  for (const error of [null, 500, { time: 1, data: { id: 1000, sales7d: { RUB: 30 } } }]) {
    const r = lab()
    r.fixtures['v2/full-history/1000'] = error
    await r.go('/start')
    await r.flush()
    const v = await r.results()
    assert.equal(v.raw.length, 1)
    assert.equal(v.found.length, 0)
    assert.ok(r.calls.length <= 7)
    assert.match((await r.go('status')).text, /История/)
  }
})
test('Короткий Retry-After, дата HTTP и тайм-аут. Отклонить посторонние URL', async () => {
  const r = lab()
  let count = 0
  r.fixtures['full-export/RUB'] = (url) =>
    ++count === 1
      ? { url, ok: false, status: 429, headers: { get: () => new Date(r.now() + 9000).toUTCString() } }
      : { ok: true, url, json: async () => r.manifest }
  await r.go('/start')
  await r.step()
  assert.equal(r.queue[0].delay, 9)
  await r.flush()
  assert.equal((await r.db.get()).checked, 1)
  const late = async (url) => ({
    url,
    ok: true,
    json: async () => {
      r.add(21000)
      return {}
    }
  })
  await assert.rejects(read(late, 'full-export/RUB', r.now), /Тайм-аут/)
  await assert.rejects(
    read(
      async (url) => ({
        url,
        ok: true,
        json: async () => {
          throw Error()
        }
      }),
      'full-export/RUB'
    ),
    /JSON/
  )
  for (const k of ['v2/full-history/0?x', 'full-export/000', 'full-export/RUB#', 'v2/full-history/-1'])
    assert.throws(() => pathFor(k))
})
test('Размер каждой записи KV при 500 предложениях и длинных названиях', async () => {
  const rows = Array.from({ length: 500 }, (_, i) => [
    String(1000 + i),
    30000,
    'Ы'.repeat(170) + ' Case',
    10,
    0,
    0,
    ''
  ])
  const r = lab([rows])
  await r.go('/start')
  await r.flush()
  for (const v of r.kv.map.values()) {
    assert.equal(bytes(v), Buffer.byteLength(JSON.stringify(v)))
    assert.ok(bytes(v) < 64000)
  }
  assert.ok(views(await r.db.get(), r.now()).found.length > 0)
})
test('Кнопка перепроверки во время обхода сохраняет один запрос и сверяет прежнюю цену', async () => {
  const r = lab([[row(0)], [row(1)]])
  await r.go('/start')
  await r.step()
  const cmd = 'again:1000:30000|0'
  await r.go(cmd)
  await r.go(cmd)
  assert.equal(r.queue.length, 1)
  assert.equal((await r.db.get()).request?.id, '1000')
  r.parts[0][0][1] = 32000
  await r.flush()
  assert.equal((await r.db.get()).request, null)
  assert.match((await r.go('status')).text, /Цена изменилась/)
  assert.equal((await r.results()).found.length, 1)
  assert.equal(r.calls.filter((x) => x === 'full-export/' + file(0)).length, 2)
})
test('Изменение неактивного списка при чтении не портит блокировку и сохраняет имя', async () => {
  const r = lab()
  await r.go('/start')
  const job = r.queue.shift()
  let once = false
  const other = engine({
    ...r.env,
    fetcher: async (...a) => {
      if (!once) {
        once = true
        await r.go('/add Clutch Case')
      }
      return r.env.fetcher(...a)
    }
  })
  await other.run(job.input)
  await r.flush()
  const s = await r.db.get()
  assert.equal(s.job, null)
  assert.deepEqual(s.watch, ['Clutch Case'])
  assert.equal(s.checked, 1)
})
test('Невозможно сопоставить противоречивый StatTrak, Souvenir и атрибуты варианта', () => {
  const r = lab()
  const m = { ...r.manifest, format: [...r.manifest.format, 'stattrak', 'souvenir', 'premium'] }
  for (const flags of [
    [true, false, false],
    [false, true, false],
    [false, false, true]
  ]) {
    assert.equal(select([[...row(0), ...flags]], m, 0, initial(), r.now()).lots.length, 0)
  }
  const v = r.orders.items['10_0']
  for (const flags of [{ stattrak: true }, { souvenir: 1 }, { premium: true }, { ambiguous: true }]) {
    const lot = { name: name(0), key: '10_0' }
    match([lot], { ...r.orders, items: { '10_0': { ...v, ...flags } } }, r.now())
    assert.ok(!lot.bid)
  }
})
test('Ошибка JSON, недостоверный URL и доклад об устаревших заявках', async () => {
  const r = lab()
  await assert.rejects(
    read(async () => ({ ok: true, json: async () => ({}) }), 'full-export/RUB'),
    /Адрес/
  )
  r.orders.time -= 310
  await r.go('/start')
  await r.flush()
  assert.match((await r.go('status')).text, /Заявки устарели/)
  assert.equal((await r.results()).found.length, 0)
})
test('Пять конфликтов записи прекращают команду без потери данных. Повреждённый этап освобождает очередь', async () => {
  const r = lab()
  await r.go('/start')
  const saved = r.kv.compareAndSwap
  r.kv.compareAndSwap = async () => ({ ok: false })
  await assert.rejects(
    r.db.change((s) => {
      s.on = false
      return true
    }),
    /Повторите/
  )
  r.kv.compareAndSwap = saved
  await r.db.change((s) => {
    s.job.stage = 'invalid'
    return true
  })
  const input = r.queue.shift().input
  await r.worker.run({ ...input, stage: 'invalid' })
  assert.equal((await r.db.get()).job, null)
  assert.equal((await r.db.get()).on, true)
})
test('Возраст заявки и продаж пересчитывается при открытии, ложной прибыли в карточке нет', async () => {
  const r = lab()
  await r.go('/start')
  await r.flush()
  for (const [key, reason] of [
    ['bidAt', /Заявка устарела/],
    ['statsAt', /Статистика устарела/]
  ]) {
    await r.db.change((s) => {
      s.lots[0].bidAt = r.now()
      s.lots[0][key] = 1
      return true
    })
    const result = await r.results()
    assert.equal(result.found.length, 0)
    assert.match(result.raw[0].reason, reason)
  }
})
test('Нулевая заявка и 429 у заявок сохраняют дешёвые предложения и не обходят паузу источника', async () => {
  const r = lab()
  r.fixtures['v2/prices/orders/RUB'] = 429
  await r.go('/start')
  await r.flush()
  assert.equal((await r.results()).raw.length, 1)
  await r.go('scan')
  assert.equal(r.queue.length, 0)
  assert.ok((await r.db.get()).wait > r.now())
})
test('Холодный запуск при отказе каталога, чтение из кэша и повторное получение устаревшей истории', async () => {
  const r = lab()
  await r.go('/start')
  await r.flush()
  await r.go('scan')
  await r.flush()
  const count = () => r.calls.filter((k) => k.endsWith('/1000')).length
  assert.equal(count(), 1)
  await r.db.history('1000', { statsAt: 1, sales: 80 })
  await r.go('scan')
  await r.flush()
  assert.equal(count(), 2)
  r.fixtures['v2/full-history/all'] = 503
  await r.go('scan')
  await r.flush()
  assert.equal((await r.results()).raw.length, 1)
  assert.match((await r.go('status')).text, /Каталог/)
})
test('Сравнение ID численное, лимиты выдачи при перепроверке соблюдаются', async () => {
  const rows = Array.from({ length: 42 }, (_, i) => row(i))
  rows[2][0] = '2'
  rows[3][0] = '10'
  const r = lab([rows])
  await r.go('/start')
  await r.flush()
  const result = await r.results()
  assert.equal(result.found.length, 40)
  assert.deepEqual(
    result.found.slice(0, 2).map((x) => x.id),
    ['2', '10']
  )
})
test('Восстановление пропущенной части того же снимка без перечитывания исправной', async () => {
  const r = lab([[row(0)], [row(1)]])
  r.fixtures['full-export/' + file(0)] = 404
  await r.go('/start')
  await r.flush()
  r.fixtures['full-export/' + file(0)] = r.parts[0]
  await r.go('scan')
  await r.flush()
  assert.equal((await r.db.get()).rounds, 1)
  assert.equal(r.calls.filter((x) => x.endsWith(file(1))).length, 1)
})
test('Цены 49,99 и 500,01 исключены до чтения заявок и истории', async () => {
  const r = lab([[row(0, 4999), row(1, 50001)]])
  await r.go('/start')
  await r.flush()
  assert.equal(r.calls.length, 2)
  assert.equal((await r.db.get()).last.reasons['Цена или бюджет'], 2)
})
test('Снимок устарел перед чтением или во время загрузки. Ложного успеха нет', async () => {
  for (const stale of [true, false]) {
    const r = lab()
    r.manifest.time -= stale ? 301 : 297
    r.fixtures['full-export/' + file(0)] = (url) => {
      r.add(3000)
      return { ok: true, url, json: async () => r.parts[0] }
    }
    await r.go('/start')
    await r.flush()
    assert.equal((await r.db.get()).lastOK, 0)
    assert.match((await r.go('status')).text, /устарели/)
  }
})
test('Истечение страницы KV оставляет исходный лот с причиной отсутствия статистики', async () => {
  const r = lab()
  await r.go('/start')
  await r.step()
  for (const k of r.kv.map.keys()) if (k.includes('/page/')) r.kv.map.delete(k)
  await r.flush()
  assert.equal((await r.results()).raw.length, 1)
  assert.match((await r.go('status')).text, /Очередь статистики устарела/)
})
test('Устаревший в очереди лот не запускает запрос истории', async () => {
  const r = lab()
  r.manifest.time -= 296
  await r.go('/start')
  await r.flush()
  assert.equal((await r.results()).found.length, 0)
  assert.equal(r.calls.filter((x) => x.endsWith('/1000')).length, 0)
  assert.equal((await r.db.get()).last.reasons['Лот устарел в очереди'], 1)
})
test('429 при ожидающей перепроверке снимает неподтверждённый лот и не создаёт лишний запрос', async () => {
  const r = lab()
  await r.go('/start')
  await r.step()
  await r.go('again:1000:30000|0')
  r.fixtures['v2/full-history/all'] = 429
  await r.flush()
  const state = await r.db.get()
  assert.equal(state.lots.length, 0)
  assert.equal(state.request, null)
  assert.match(state.status, /не подтверждён/)
  assert.equal(r.calls.length, 4)
})
