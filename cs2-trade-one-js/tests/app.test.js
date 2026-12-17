import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rig } from './helpers.js'
import { wallet, report } from '../src/core/rules.js'
import { demo, names } from '../src/market/demo.js'
test('Владелец и личный чат обязательны, в том числе для задачи', async () => {
  const r = rig()
  for (const other of [{ user: 'outsider' }, { kind: 'group' }, { chat: 'other' }]) {
    assert.equal((await r.go('start', null, other)).denied, true)
    assert.equal(r.get().job, null)
    assert.equal((await r.app.run(other)).denied, true)
  }
  assert.equal(r.get().rev, 0)
})
test('Маршрут 300 → 400, атомарный резерв и повтор события', async () => {
  const r = rig()
  await r.prepare()
  assert.equal(wallet(r.b()).reserved, 30000)
  const event = r.event('confirm', 1)
  await Promise.all([r.app.action(event), r.app.action(event), r.go('confirm')])
  assert.equal(r.b().cash, 270000)
  assert.equal(wallet(r.b()).reserved, 0)
  assert.equal(r.b().positions.length, 1)
  assert.equal(report(r.b(), Date.now(), 0).closed, 0)
  await r.go('position:1001')
  await r.go('sell:1001')
  await r.go('confirm')
  assert.equal(wallet(r.b()).available, 300000)
  assert.equal(r.b().cash, 306000)
  assert.equal(r.b().history.at(-1).profit, 6000)
  await r.app.action(event)
  assert.equal(r.b().positions.length, 0)
  await r.go('home')
  await r.buy()
  assert.equal(r.b().cash, 306000)
})
test('Убыток по введённой цене, ручная пометка', async () => {
  const r = rig()
  await r.buy()
  await r.go('position:1001')
  await r.go('manual:1001')
  await r.go('submit', '250,00')
  await r.go('confirm')
  assert.equal(r.b().cash, 292500)
  assert.equal(r.b().history.at(-1).profit, -7500)
  assert.match(r.b().history.at(-1).note, /учеб/i)
})
test('Исчезнувшая заявка, новая продажа по текущей цене без лота продавца', async () => {
  const r = rig()
  await r.buy()
  await r.go('home')
  await r.go('next')
  await r.go('next')
  await r.go('to:positions')
  await r.go('position:1001')
  assert.match((await r.go('sell:1001')).notice, /Нет заявки/)
  assert.equal(r.b().positions.length, 1)
  await r.go('home')
  await r.go('next')
  await r.go('to:positions')
  await r.go('position:1001')
  await r.go('sell:1001')
  await r.go('confirm')
  assert.equal(r.b().cash, 292500)
})
for (const [title, mutate] of [
  ['Цена', (q) => q.price++],
  ['Заявка', (q) => q.bid++],
  ['Продажи', (q) => (q.sales = 19)],
  ['Лот исчез', (q) => (q.id = '7')],
  ['Износ', (q) => (q.name = names[1])]
])
  test('Перед списанием повторно проверяется условие • ' + title, async () => {
    let change = false
    const r = rig({
      source: {
        ...demo,
        async read(...args) {
          const d = await demo.read(...args)
          if (change) mutate(d.lots[0])
          return d
        }
      }
    })
    await r.prepare()
    change = true
    await r.go('confirm')
    assert.equal(r.b().cash, 300000)
    assert.equal(r.b().pending, null)
    assert.equal(r.b().history.at(-1).type, 'reject')
  })
test('30 секунд и чужие кнопки', async () => {
  const r = rig()
  await r.prepare()
  await r.go('confirm', null, { user: 'bad' })
  assert.equal(r.b().cash, 300000)
  r.add(30000)
  assert.match((await r.go('confirm')).notice, /Истекло/)
  assert.equal(r.b().pending, null)
  assert.equal(r.b().cash, 300000)
})
test('Смена источника и версии обесценивает кнопку', async () => {
  const r = rig()
  await r.prepare()
  const event = r.event('confirm')
  await r.edit('min', '90')
  await r.app.action(event)
  assert.equal(r.b().cash, 300000)
  await r.go('home')
  await r.buy()
  await r.go('to:settings')
  await r.go('source')
  assert.equal(r.get().source, 'market')
  assert.equal(r.b().cash, 300000)
  await r.app.action(event)
  assert.equal(r.get().demo.cash, 270000)
  assert.equal(r.get().market.cash, 300000)
})
test('Лимит ниже вложений, четвёртая позиция, параллельный резерв последнего места', async () => {
  const r = rig()
  await r.buy()
  await r.edit('limit', '100')
  assert.equal(r.b().positions.length, 1)
  assert.equal(wallet(r.b()).available, 0)
  await r.edit('limit', '8000')
  assert.equal(r.b().cash, 270000)
  await r.go('home')
  await r.go('scan')
  async function prepareNext() {
    await r.go('to:find')
    const card = r.app.view().buttons.find((x) => x.action.startsWith('card:'))
    await r.go(card.action)
    return 'buy:' + card.action.split(':')[1]
  }
  await r.go(await prepareNext())
  await r.go('confirm')
  const buy = await prepareNext()
  await Promise.all([r.go(buy), r.go(buy)])
  assert.equal(wallet(r.b()).used, 3)
  await r.go('confirm')
  assert.equal(r.b().positions.length, 3)
  await r.go(await prepareNext())
  assert.equal(r.b().pending, null)
})
test('Курсор, уведомления, минимум, скрытие', async () => {
  const r = rig()
  await r.go('scan')
  assert.equal(r.b().cursor, 20)
  assert.equal(r.b().feed.length, 5)
  assert.ok(r.b().last.partial)
  await r.go('home')
  await r.go('scan')
  assert.equal(r.b().cursor, 0)
  await r.go('home')
  await r.go('scan')
  assert.equal(r.b().feed.filter((x) => x.id === '1001').length, 1)
  await r.go('home')
  await r.go('next')
  await r.go('scan')
  await r.go('home')
  await r.go('scan')
  assert.equal(r.b().feed.filter((x) => x.id === '1001').length, 2)
  await r.go('to:find')
  await r.go('card:1001')
  await r.go('hide:1001')
  assert.ok(r.b().hidden.includes('1001'))
})
test('Пауза, задача не раньше срока, повтор и одновременный запуск', async () => {
  let reads = 0
  const r = rig({
    source: {
      ...demo,
      read(...args) {
        reads++
        return demo.read(...args)
      }
    }
  })
  await r.go('start')
  const job = r.get().job
  await r.tick()
  assert.equal(reads, 0)
  r.add(300000)
  await Promise.all([r.tick(), r.tick(), r.go('scan')])
  assert.equal(reads, 1)
  await r.go('home')
  await r.go('pause')
  await r.app.run(job)
  assert.equal(reads, 1)
  await r.go('scan')
  assert.equal(reads, 2)
})
test('Автопокупка только при активном поиске, лучшие три', async () => {
  const r = rig()
  await r.go('to:settings')
  await r.go('auto')
  await r.go('enable')
  await r.go('home')
  await r.go('scan')
  assert.equal(r.b().positions.length, 0)
  await r.go('home')
  await r.go('start')
  r.add(300000)
  await r.tick()
  assert.equal(r.b().positions.length, 3)
  assert.ok(r.b().positions[0].profit >= r.b().positions[1].profit)
  await r.go('stop')
  assert.ok(!r.get().job && !r.b().auto)
})
test('Остановить всё при повторном чтении отменяет старую задачу', async () => {
  const block = Promise.withResolvers(),
    ready = Promise.withResolvers()
  const r = rig({
    source: {
      ...demo,
      async read(list, opts) {
        if (opts.force) {
          ready.resolve()
          await block.promise
        }
        return demo.read(list, opts)
      }
    }
  })
  await r.go('to:settings')
  await r.go('auto')
  await r.go('enable')
  await r.go('home')
  await r.go('start')
  r.add(300000)
  const running = r.tick()
  await ready.promise
  await r.go('stop')
  await r.go('start')
  block.resolve()
  await running
  assert.equal(r.b().cash, 300000)
})
test('Ручной сбой и дальнейшее восстановление', async () => {
  const r = rig()
  await r.go('fault')
  assert.match(r.b().last.error, /сбой/)
  assert.ok(!r.b().lastOK)
  await r.go('home')
  await r.go('scan')
  assert.ok(r.b().lastOK)
})
test('Новое ограничение перепродажи блокирует уже подготовленную продажу', async () => {
  let locked = false
  const r = rig({
    source: {
      ...demo,
      async read(...args) {
        const data = await demo.read(...args)
        if (locked) data.quotes[0].tradableAt = Date.UTC(2027, 0, 1)
        return data
      }
    }
  })
  await r.buy()
  await r.go('position:1001')
  await r.go('sell:1001')
  locked = true
  await r.go('confirm')
  assert.equal(r.b().cash, 270000)
  assert.equal(r.b().positions.length, 1)
  assert.match(r.b().history.at(-1).note, /ограничена/)
})
test('Изменение заявки при закрытии оставляет позицию', async () => {
  let shift = false
  const r = rig({
    source: {
      ...demo,
      async read(...args) {
        const data = await demo.read(...args)
        if (shift) data.quotes[0].bid++
        return data
      }
    }
  })
  await r.buy()
  await r.go('position:1001')
  await r.go('sell:1001')
  shift = true
  await r.go('confirm')
  assert.equal(r.b().cash, 270000)
  assert.match(r.b().history.at(-1).note, /изменилась/)
})
test('После снижения лимита запрещён резерв, при истечении резерв освобождается', async () => {
  const r = rig()
  await r.edit('limit', '299.99')
  await r.go('home')
  await r.prepare()
  assert.equal(r.b().pending, null)
  assert.equal(r.b().cash, 300000)
  await r.edit('limit', '300')
  await r.go('home')
  await r.prepare()
  assert.equal(wallet(r.b()).available, 0)
  r.add(31000)
  r.app.view()
  assert.equal(wallet(r.b()).available, 30000)
})
test('Поиск по каталогу, изменение списка во время обхода и позиция страницы', async () => {
  const r = rig()
  await r.go('to:settings')
  await r.go('scope')
  await r.go('home')
  await r.go('scan')
  assert.equal(r.b().last.total, names.length)
  await r.go('home')
  await r.go('to:watch')
  await r.go('page:1')
  await r.go('remove:6')
  assert.equal(r.b().cursor, 0)
  assert.equal(r.b().watch.length, 29)
  await r.go('search')
  await r.go('submit', 'Prisma 2')
  await r.go('pick:0')
  await r.go('pick:0')
  assert.equal(r.b().watch.length, 30)
  assert.match((await r.go('back')).paging, /^2 /)
})
test('При недоступности каталога указывается фактический охват', async () => {
  const r = rig({
    source: {
      ...demo,
      async catalog() {
        throw Error('offline')
      }
    }
  })
  await r.go('to:settings')
  await r.go('scope')
  await r.go('home')
  await r.go('scan')
  assert.equal(r.b().last.total, 30)
  assert.ok(r.b().last.partial)
  assert.match(r.b().last.reasons.flat().join(), /Каталог недоступен/)
})
test('Новая минимальная цена скрытого лота не вызывает уведомления до возврата', async () => {
  const r = rig()
  await r.go('scan')
  await r.go('to:find')
  await r.go('card:1001')
  await r.go('hide:1001')
  await r.go('home')
  await r.go('next')
  await r.go('scan')
  assert.equal(r.b().feed.filter((x) => x.id === '1001').length, 1)
  await r.go('to:find')
  await r.go('hidden')
  await r.go('show:1001')
  for (let i = 0; i < 2; i++) {
    await r.go('home')
    await r.go('scan')
  }
  assert.equal(r.b().feed.filter((x) => x.id === '1001').length, 2)
})
test('Остановка с резервом и подтверждение из старого экрана', async () => {
  const r = rig()
  await r.go('start')
  await r.prepare()
  const e = r.event('confirm')
  await r.go('stop')
  await r.go('start')
  await r.app.action(e)
  assert.equal(wallet(r.b()).reserved, 0)
  assert.equal(r.b().cash, 300000)
})
test('Параллельная проверка не заменяет свежие данные другой версии', async () => {
  const hold = Promise.withResolvers(),
    started = Promise.withResolvers()
  const r = rig({
    source: {
      ...demo,
      async read(...args) {
        started.resolve()
        await hold.promise
        return demo.read(...args)
      }
    }
  })
  const scan = r.go('scan')
  await started.promise
  await r.edit('max', '290')
  hold.resolve()
  await scan
  assert.ok(!r.b().findings.length)
})
test('Сброс демо не затрагивает сохранённую рыночную книгу', async () => {
  const r = rig()
  await r.go('to:settings')
  await r.go('source')
  await r.go('scan')
  const before = r.b()
  await r.go('to:settings')
  await r.go('source')
  await r.go('reset')
  await r.go('clear')
  assert.deepEqual(r.get().market, before)
})
test('Простой повтор скана, нулевая активность при выключенной автоматике', async () => {
  const r = rig()
  await r.go('start')
  r.add(300000)
  const job = r.get().job
  await r.tick()
  const after = r.b().cursor
  r.add(300000)
  await r.app.run(job)
  assert.equal(r.b().cursor, after)
  assert.equal(r.b().cash, 300000)
})
test('В ленте сначала самые прибыльные карточки, переход по уведомлению', async () => {
  const r = rig()
  await r.go('scan')
  const feed = r.app.view().feed
  assert.deepEqual(
    feed.map((f) => f.id),
    ['1017', '1005', '1001', '1007', '1008']
  )
  const response = await r.go('open:1001')
  assert.equal(response.state, 'card')
  assert.equal(response.trade.id, '1001')
})
test('Два предложения с одним ID в свежем снимке не допускают покупку', async () => {
  let split = false
  const r = rig({
    source: {
      ...demo,
      async read(...args) {
        const data = await demo.read(...args)
        if (split) data.lots.push({ ...data.lots[0], bid: 100000 })
        return data
      }
    }
  })
  await r.prepare()
  split = true
  await r.go('confirm')
  assert.equal(r.b().cash, 300000)
})
test('Плановая задача сама освобождает просроченный резерв без открытой панели', async () => {
  const r = rig()
  await r.go('start')
  await r.prepare()
  r.add(300000)
  await r.tick()
  assert.equal(r.b().pending, null)
  assert.equal(r.b().cash, 300000)
})
test('Дополнительная комиссия не позволяет закрыть сделку с отрицательной чистой выручкой', async () => {
  const r = rig()
  await r.buy()
  await r.edit('sellCost', '10')
  await r.go('to:positions')
  await r.go('position:1001')
  await r.go('manual:1001')
  const result = await r.go('submit', '5')
  assert.match(result.notice, /Расходы/)
  assert.equal(r.b().pending, null)
  assert.equal(r.b().positions.length, 1)
})
test('Автопокупка на последнем месте учитывает ручной резерв', async () => {
  const r = rig()
  await r.edit('slots', '1')
  await r.go('auto')
  await r.go('enable')
  await r.go('home')
  await r.go('start')
  r.add(295000)
  await r.prepare()
  r.add(5000)
  await r.tick()
  assert.equal(r.b().positions.length, 0)
  assert.equal(wallet(r.b()).reserved, 30000)
  await r.go('confirm')
  assert.equal(r.b().positions.length, 1)
  assert.equal(r.b().cash, 270000)
})
test('Серия ошибок не влияет на журнал второго источника', async () => {
  const r = rig()
  await r.go('fault')
  await r.go('home')
  r.add(60000)
  await r.go('fault')
  assert.equal(r.b().last.reasons.length, 1)
  assert.equal(r.get().market.history.length, 0)
  assert.equal(report(r.b(), Date.UTC(2026, 11, 17, 11), 1).scans, 2)
})
