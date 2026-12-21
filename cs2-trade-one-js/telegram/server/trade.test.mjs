import { test } from 'node:test'
import assert from 'node:assert/strict'
import { laboratory } from './lab.mjs'
import { DAY, economics, totals, exitPrice, permit, plan } from './strategy.mjs'
import { journal } from './journal.mjs'
import { market } from './exchange.mjs'

test('Точные копейки, безубыточность, 300→400 и 300→380, две границы и стресс', (t) => {
  const l = laboratory(t),
    c = l.activate()
  const a = economics(30000, 40000, c)
  assert.deepEqual([a.diff, a.max, a.pass, a.be, a.roi, a.stress], [6000, 31000, true, 33334, 20, 2400])
  const b = economics(30000, 38000, c)
  assert.deepEqual([b.diff, b.pass, b.max], [4200, false, 29200])
  assert.equal(economics(31000, 40000, c).pass, true)
  assert.equal(economics(31001, 40000, c).pass, false)
  assert.equal(economics(30001, 36667, { ...c, profit: 0 }).pass, false)
  assert.equal(economics(30000, 36667, { ...c, profit: 0 }).pass, true)
  assert.equal(economics(30000, 40001, { ...c, buyCost: 100, sellCost: 100 }).diff, 5800)
  assert.equal(plan(l.lot, l.lot.series, 38000, c, l.now()).diff, 4199)
})
test('Начальное состояние без права списания, чужой владелец, запрет подмены аккаунта', async (t) => {
  const l = laboratory(t)
  assert.throws(() => journal(l.kv.sql, '8'))
  await assert.rejects(l.buy())
  assert.throws(() => l.j.activate(l.steam, 0))
  l.activate()
  l.steam = '76561198000000002'
  await assert.rejects(l.buy(), /Steam ID/)
  assert.equal(l.posted.length, 0)
})
test('Альфаскин. Покупка, подтверждённое поступление, выставление, переоценка, удержание и фактическое зачисление', async (t) => {
  const l = laboratory(t)
  const c = l.activate()
  await l.buy()
  const write = l.posted[0]
  assert.equal(write.m, 'buy')
  assert.equal(write.a.id, '1000')
  assert.equal(write.a.price, 30000)
  assert.equal(write.a.buy_alfaskin, 1)
  assert.equal(write.intent.reserve, 30000)
  assert.equal(write.intent.custom, write.a.custom_id)
  assert.equal(write.intent.pending, 'buy')
  await l.sync()
  assert.equal(totals(l.j.all(), c, l.now()).invested, 30000)
  l.receive()
  await l.sync()
  assert.equal(l.posted[1].intent.pending, 'list')
  assert.deepEqual(l.posted[1].body, { items: [{ id: 'YWJj', price: 42750 }] })
  assert.equal(l.position().state, 'listing')
  await l.sync()
  assert.equal(l.position().state, 'listed')
  assert.equal(totals(l.j.all(), c, l.now()).actual, 0)
  l.competitor = 40501
  await l.sync()
  assert.equal(l.posted[2].m, 'set-price')
  assert.equal(l.posted[2].a.price, 40500)
  assert.equal(l.posted[2].intent.pending, 'price')
  await l.sync()
  l.final(40500, 35500)
  await l.sync()
  assert.equal(l.position().state, 'settling')
  assert.equal(totals(l.j.all(), c, l.now()).actual, 0)
  l.t.value += DAY
  l.cash = 1055
  await l.sync()
  const a = totals(l.j.all(), c, l.now(), l.cash * 100)
  assert.equal(a.actual, 5500)
  assert.equal(a.expected, 0)
  assert.equal(a.available, 90000)
  assert.equal(l.position().actualFee, 5000)
  assert.equal(l.posted.length, 3)
})
test('Steam. Защита, точный новый asset ID и tradable, никакой продажи чужих вещей', async (t) => {
  const l = laboratory(t, 'STEAM')
  l.activate()
  await l.buy()
  l.receive()
  await l.sync()
  assert.equal(l.posted.length, 1)
  l.t.value += DAY * 8
  l.own = []
  l.inventory[0].id = '999'
  await l.sync()
  assert.equal(l.posted.length, 1)
  l.inventory[0].id = '888'
  l.inventory[0].tradable = 0
  await l.sync()
  assert.equal(l.posted.length, 1)
  l.inventory[0].tradable = 1
  await l.sync()
  assert.equal(l.posted[1].m, 'add-to-sale')
  assert.equal(l.posted[1].a.id, '888')
  assert.equal(l.posted[1].a.price, 42750) // После защиты нет повторной скидки за ожидание недели.
})
test('Разрыв после покупки, перезапуск, резерв и однократное списание', async (t) => {
  const l = laboratory(t)
  const c = l.activate()
  l.break = 'buy'
  await assert.rejects(l.buy())
  const id = l.position().custom
  l.restart()
  const receipt = l.ops.pop()
  await l.worker.cycle([l.lot])
  assert.equal(l.posted.length, 1)
  assert.equal(l.position().custom, id)
  const a = totals(l.j.all(), c, l.now(), 100000)
  assert.equal(a.reserved, 30000)
  assert.equal(a.available, 60000)
  assert.throws(() => permit(c, l.j.all(), { ...l.lot, id: '2001' }, 30000, 80000, l.now()), /сверка/)
  l.ops.push(receipt)
  await l.sync()
  assert.equal(l.position().paid, 30000)
  assert.equal(l.position().unknown, false)
  assert.equal(l.posted.length, 1)
})
test('Одновременная команда, два сканирования и повторное событие дают одну покупку', async (t) => {
  const l = laboratory(t)
  l.activate()
  await Promise.allSettled([l.buy(), l.buy(), l.worker.cycle([l.lot]), l.worker.cycle([l.lot])])
  assert.equal(l.posted.length, 1)
  assert.equal(l.j.all().length, 1)
  assert.equal(
    l.kv.sql.prepare("SELECT count(*) AS n FROM trade_events WHERE kind='intent.buy'").get().n,
    1
  )
})
for (const [condition, patch] of [
  ['лот исчез', { book: 0 }],
  ['дороже порога', { book: 35000 }],
  ['недоступная перепродажа', { change: { tradable: false } }],
  ['не тот класс', { change: { class: 15 } }],
  ['фаза', { change: { extra: { phase: 'p1' } } }],
  ['источник изменился', { change: { source: 'STEAM' } }],
  ['нет ликвидности', { median: 0 }],
  ['другой счёт', { currency: 'USD' }],
  ['недостаточно средств', { cash: 299.99 }],
  ['есть конкурент', { competitor: 38000 }],
  ['запрет продаж', { flags: { site_notmpban: false } }],
  [
    'чужой инвентарь уже содержит вариант',
    { inventory: [{ market_hash_name: 'Series 0 Case', classid: '10', instanceid: '0', assetid: '90' }] }
  ]
])
  test('До списания остановлено • ' + condition, async (t) => {
    const l = laboratory(t)
    l.activate()
    Object.assign(l, patch)
    await assert.rejects(l.buy())
    assert.equal(l.posted.length, 0)
  })
test('Нет онлайн-клиента Steam, деньги не затронуты', async (t) => {
  const l = laboratory(t, 'STEAM')
  l.activate()
  l.flags.site_online = false
  await assert.rejects(l.buy(), /MarketApp/)
  assert.equal(l.posted.length, 0)
})
test('Лимит фактической цены пересчитывается перед входом', async (t) => {
  const l = laboratory(t)
  l.activate()
  l.book = 29000
  await l.buy()
  assert.equal(l.posted[0].a.price, 29000)
  assert.equal(l.position().reserve, 29000)
})
test('Сверка отмены покупки и возврата, без преждевременного освобождения средств', async (t) => {
  const l = laboratory(t)
  l.activate()
  await l.buy()
  for (const x of [l.info, l.ops[0]]) x.stage = '5'
  await l.sync()
  assert.equal(l.position().state, 'review')
  assert.equal(l.position().reserve, 30000)
  l.cash = 1000
  await l.sync()
  assert.equal(l.position().state, 'refund')
  assert.equal(l.position().result, 0)
})
test('При отмене продажи и штрафах сверка не создаёт фиктивную прибыль', async (t) => {
  const l = laboratory(t)
  const c = l.activate()
  await l.buy()
  l.receive()
  await l.sync()
  await l.sync()
  l.final(42750, 38475, false)
  l.ops[1].stage = '5'
  await l.sync()
  assert.equal(l.position().state, 'review')
  assert.equal(totals(l.j.all(), c, l.now()).actual, 0)
})
test('Стоп в момент запроса баланса, прямо перед резервом', async (t) => {
  const l = laboratory(t)
  l.activate()
  let n = 0
  l.before = (m) => {
    if (m === 'get-money' && ++n === 2) l.j.stop()
  }
  await assert.rejects(l.buy())
  assert.equal(l.posted.length, 0)
})
test('Пауза даёт завершить продажу, стоп сохраняет выставление без новых действий', async (t) => {
  const l = laboratory(t)
  l.activate()
  await l.buy()
  l.j.stop(true)
  await assert.rejects(l.buy())
  l.receive()
  await l.sync()
  await l.sync()
  assert.equal(l.position().state, 'listed')
  l.j.stop()
  l.competitor = 38000
  await l.sync()
  l.j.stop(true)
  await l.sync()
  assert.equal(l.j.config().mode, 'stop')
  assert.equal(l.posted.length, 2)
  l.final(42750, 38475, false)
  l.cash = 1084.75
  await l.sync()
  assert.equal(l.position().result, 8475)
})
test('Разрыв выставления и переоценки. Восстановление только по своему asset и цене', async (t) => {
  const l = laboratory(t)
  l.activate()
  await l.buy()
  l.receive()
  l.break = 'alfaskin-mass-add-to-sale'
  await assert.rejects(l.sync())
  l.restart()
  l.own[0].assetid = '111'
  await l.sync()
  assert.equal(l.position().pending, 'list')
  l.own[0].assetid = '888'
  await l.sync()
  assert.equal(l.position().listing, '2000')
  l.competitor = 41001
  l.break = 'set-price'
  await assert.rejects(l.sync())
  l.restart()
  await l.sync()
  assert.equal(l.position().ask, 41000)
  assert.equal(l.posted.length, 3)
})
test('Бюджет, один вид, число позиций, дневная потеря и отдельное право убытка', (t) => {
  const l = laboratory(t)
  const c = l.activate()
  const p = { lot: { ...l.lot, id: '1003' }, paid: 30000, entry: 0, asset: '8', state: 'held' }
  for (const limit of [
    { perBuy: 29500 },
    { perName: 59000, perBuy: 30000 },
    { count: 1 },
    { budget: 59000, perName: 50000 }
  ]) {
    assert.throws(() => permit({ ...c, ...limit }, [p], l.lot, 30000, 100000, l.now()))
  }
  const loss = { lot: p.lot, state: 'closed', closed: l.now(), result: -10000 }
  assert.throws(() => permit(c, [loss], l.lot, 30000, 100000, l.now()), /дневной/)
  assert.doesNotThrow(() => permit(c, [loss], l.lot, 30000, 100000, l.now() + DAY))
  assert.equal(exitPrice(p, 20000, c, 1000), 33334)
  assert.equal(exitPrice(p, 20000, { ...c, allowLoss: true, loss: 900 }, 1000), 32334)
  assert.equal(exitPrice(p, 20000, { ...c, allowLoss: true, loss: 900 }, 0), 33334)
})
test('Недоступность ключа и сбой транспорта не выводят секрет', async () => {
  const api = market({ key: '', pace: async () => {} })
  await assert.rejects(api.balance(), /терминале/)
  const other = market({
    key: 'fixture',
    pace: async () => {},
    send: async () => {
      throw Error('private-test-value')
    }
  })
  await assert.rejects(other.balance(), (e) => !e.message.includes('private-test-value'))
})
test('Изменение комиссии и зачисление после задержки. До точного расчёта доход нулевой', async (t) => {
  const l = laboratory(t)
  l.activate()
  await l.buy()
  l.receive()
  await l.sync()
  await l.sync()
  l.final(42750, 37500, false)
  l.hold = 375
  await l.sync()
  assert.equal(l.position().state, 'settling')
  assert.equal(l.position().result, undefined)
  l.hold = 0
  l.cash = 1075
  await l.sync()
  assert.equal(l.position().result, 7500)
  assert.equal(l.j.config().mode, 'stop')
  assert.equal(l.j.config().fee, null)
  assert.throws(() => l.j.activate(l.steam, l.j.config().revision), /Комиссия/)
})
test('Помеха связке asset ID не приводит к продаже существующего предмета', async (t) => {
  const l = laboratory(t)
  l.activate()
  await l.buy()
  l.receive()
  l.offers[0].items[0].assetid = 333
  await l.sync()
  assert.equal(l.posted.length, 1)
  l.offers[0].items[0].assetid = 888
  await assert.rejects(l.sync(), /разные asset/)
  assert.equal(l.posted.length, 1)
})
test('Снижение цены после получения, явный предел убытка и занятый дневной риск', async (t) => {
  const l = laboratory(t)
  l.activate()
  await l.buy()
  l.receive()
  l.competitor = 29000
  await l.sync()
  assert.equal(l.posted[1].body.items[0].price, 33334)
  await l.sync()
  l.activate({ loss: 900, allowLoss: true })
  await l.sync()
  assert.equal(l.posted[2].a.price, 32334)
  assert.equal(l.position().lossRisk, 900)
})
test('Ограничение 429 сохраняет резерв до появления сведений о покупке', async (t) => {
  const l = laboratory(t)
  l.activate()
  l.errors.buy = { status: 429, retry: '90' }
  await assert.rejects(l.buy(), /частот/)
  assert.equal(l.position().reserve, 30000)
  l.restart()
  await l.worker.cycle([l.lot])
  assert.equal(l.calls.filter((x) => x === 'buy').length, 1)
})
test('Несовпадение владельца сделки, валюты, игры и ID в истории запрещает выставление', async (t) => {
  for (const patch of [{ for: '9' }, { app: 570 }, { currency: 'USD' }, { item_id: '600' }]) {
    const l = laboratory(t)
    l.activate()
    await l.buy()
    l.receive()
    Object.assign(l.ops[0], patch)
    await assert.rejects(l.sync())
    assert.equal(l.posted.length, 1)
  }
})
test('Без доступа к личной истории Steam, asset продавца или актуального конкурента нет покупки', async (t) => {
  for (const condition of ['offline', 'zero', 'rival', 'tradeLock']) {
    const l = laboratory(t, 'STEAM')
    l.activate()
    if (condition === 'offline') l.steamOffline = true
    if (condition === 'zero') l.lot.offerAsset = '0'
    if (condition === 'rival') l.competitor = null
    if (condition === 'tradeLock') l.change = { tradable: 0 }
    await assert.rejects(l.buy())
    assert.equal(l.posted.length, 0)
    assert.equal(l.position(), undefined)
  }
})
test('Steam. Чужой обмен, отмена, неверный старый или новый ID не доказывают получение', async (t) => {
  const l = laboratory(t, 'STEAM')
  l.activate()
  await l.buy()
  l.receive()
  l.t.value += 8 * DAY
  l.own[0].status = 5
  l.own[0].assetid = '888'
  l.own[0].botid = '0'
  const receipt = l.steamHistory[0]
  l.steamHistory = []
  await l.sync()
  assert.equal(l.position().proof, undefined)
  const item = receipt.assets_received[0]
  for (const a of [
    { assetid: '888' },
    { classid: '99' },
    { new_contextid: '1' },
    { new_assetid: '777' },
    { rollback_new_assetid: '88' },
    { amount: '2' }
  ]) {
    l.steamHistory = [{ ...receipt, assets_received: [{ ...item, ...a }] }]
    try {
      await l.sync()
    } catch (e) {
      assert.ok(e.message)
    }
    assert.equal(l.position().proof, undefined)
  }
  for (const data of [{ time_init: 1 }, { status: 6 }, { assets_given: [item] }]) {
    l.steamHistory = [{ ...receipt, ...data }]
    try {
      await l.sync()
    } catch (e) {
      assert.ok(e.message)
    }
    assert.equal(l.position().asset, undefined)
  }
  assert.equal(l.posted.length, 1)
})
test('Steam. Квитанция со второй страницы доступна после перезапуска, ключи разделены', async (t) => {
  const l = laboratory(t, 'STEAM')
  l.activate()
  l.before = async (_, args) => assert.ok(!JSON.stringify(args).includes('A'.repeat(32)))
  await l.buy()
  l.receive()
  l.t.value += 8 * DAY
  l.restart()
  l.pages = (q) => ({
    response:
      q.start_after_tradeid === '12345'
        ? { trades: l.steamHistory }
        : {
            more: true,
            trades: [{ time_init: Math.floor(l.now() / 1000), tradeid: '12345', status: 3 }]
          }
  })
  await l.sync()
  assert.equal(l.position().steamTrade, '98765')
  assert.equal(l.posted[1].a.id, '888')
  assert.equal(l.posted[1].intent.asset, '888')
  assert.ok(!JSON.stringify(l.position()).includes('A'.repeat(32)))
})
test('Steam. Нет переноса ключа Market в Steam и текста ошибок из сети в чат', async () => {
  for (const steamKey of ['', 'A'.repeat(32), 'B'.repeat(32)]) {
    let n = 0
    const api = market({
      key: 'A'.repeat(32),
      steamKey,
      pace: async () => {},
      readSteam: async (k) => {
        n++
        assert.equal(k, 'B'.repeat(32))
        throw Error(k)
      },
      send: async () => ({
        status: 200,
        data: {
          success: true,
          status: {
            site_notmpban: true,
            user_token: true,
            trade_check: true,
            site_online: true,
            steam_web_api_key: true
          }
        }
      })
    })
    await assert.rejects(
      api.route('STEAM'),
      (e) => !/[AB]{32}/.test(e.message) && /Steam/.test(e.message)
    )
    assert.equal(n, steamKey.startsWith('B') ? 1 : 0)
  }
})
