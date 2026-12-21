import test from 'node:test'
import assert from 'node:assert/strict'
import { laboratory } from './lab.mjs'
import { mobile } from './mobile.mjs'
import { DAY, plan, totals } from './strategy.mjs'
import { summarizeHistory } from '../tgcloud/lib/estimate.js'

const stats = (l) => totals(l.j.all(), l.j.config(), l.now(), Math.round(l.cash * 100))
async function card(l) {
  const ui = mobile({ api: l.api, j: l.j, worker: l.worker, now: l.now, state: () => l.search })
  return (await ui.handle('t:deal:' + l.position().custom + ':0', 'button')).text
}
const samara = (t) => new Date(t + 4 * 3600000).toISOString().slice(0, 19).replace('T', ' ')
async function bought(t, options = {}) {
  const l = laboratory(t, 'STEAM')
  l.activate(options)
  await l.buy()
  l.t.value += 173000
  l.receive()
  return l
}
async function listed(t, options = {}) {
  const l = await bought(t, options)
  await l.sync()
  l.t.value += 7 * DAY + 60000
  await l.sync()
  await l.sync()
  assert.equal(l.position().state, 'listed')
  return l
}
function transfer(l) {
  const gross = l.position().ask,
    net = Math.floor(gross * 0.9)
  l.final(gross, net)
  l.ops[1].time = l.now() / 1000
  l.ops[1].settlement = l.now() / 1000 + 8 * 86400
  l.hold = net / 100
  return net
}
test('Часы. Получение спустя 173 секунды → неделя → свежая цена → передача → 8 дней → зачисление', async (t) => {
  const l = await bought(t)
  const received = l.now(),
    unlock = received + 7 * DAY
  l.t.value += 97000
  await l.sync()
  const p = l.position()
  assert.equal(p.receivedAt, received)
  assert.equal(p.unlockAt, unlock)
  assert.equal(p.state, 'locked')
  assert.equal(p.proof, '888')
  assert.ok((await card(l)).includes('Заблокирован до ' + samara(unlock) + ' Самара'))
  assert.equal(stats(l).available, 60000)
  l.t.value = unlock - 1000
  await l.sync()
  assert.equal(l.posted.length, 1)
  l.t.value = unlock + 61000
  l.median = 400
  await l.sync()
  assert.equal(l.posted[1].a.price, 38000)
  assert.equal(l.posted[1].a.id, '888')
  assert.equal(l.position().receivedAt, received)
  await l.sync()
  const credited = transfer(l)
  await l.sync()
  assert.match(await card(l), /Продан · деньги на удержании/)
  assert.equal(stats(l).pendingCredit, credited)
  assert.equal(stats(l).actual, 0)
  assert.equal(stats(l).invested, 30000)
  assert.equal(stats(l).available, 60000)
  l.restart()
  l.t.value += 8 * DAY - 1000
  l.hold = 0
  l.cash = (70000 + credited) / 100
  await l.sync()
  assert.equal(l.position().state, 'settling')
  l.t.value += 1000
  l.cash = 700
  await l.sync()
  assert.equal(l.position().state, 'settling')
  assert.equal(stats(l).available, 60000)
  l.cash = (70000 + credited) / 100
  await l.sync()
  assert.equal(l.position().state, 'closed')
  assert.equal(stats(l).available, 90000)
  assert.equal(stats(l).invested, 0)
  assert.equal(stats(l).actual, 4200)
  assert.equal(stats(l).pendingCredit, 0)
  await l.worker.cycle([])
  assert.equal(stats(l).actual, 4200)
})
test('Перезапуск в середине защиты. Продление сохраняется, нулевой settlement не сокращает срок', async (t) => {
  const l = await bought(t)
  const start = l.now()
  await l.sync()
  l.t.value += 3 * DAY
  l.restart()
  assert.equal(l.position().receivedAt, start)
  assert.equal(l.position().unlockAt, start + 7 * DAY)
  l.info.settlement += 7200
  await l.sync()
  l.info.settlement = 0
  l.ops[0].settlement = 0
  l.t.value = start + 7 * DAY + 60000
  l.restart()
  await l.sync()
  assert.equal(l.position().unlockAt, start + 7 * DAY + 7200000)
  assert.equal(l.posted.length, 1)
  l.t.value += 7200000
  await l.sync()
  assert.equal(l.posted.length, 2)
})
test('Истёкший таймер не заменяет квитанцию, обновление кэша, флаг передачи и доступность лота', async (t) => {
  const l = await bought(t)
  await l.sync()
  l.t.value += 7 * DAY + 1000
  const receipt = l.steamHistory
  l.steamHistory = []
  await l.sync()
  assert.equal(l.posted.length, 1)
  l.steamHistory = receipt
  await l.worker.cycle()
  assert.equal(l.posted.length, 1)
  l.t.value += 60000
  l.inventory[0].tradable = 0
  await l.worker.cycle()
  assert.equal(l.posted.length, 1)
  l.inventory[0].tradable = 1
  l.inventory[0].tradable_after = (l.now() + DAY) / 1000
  await l.worker.cycle()
  assert.equal(l.posted.length, 1)
  assert.equal(l.position().unlockAt, l.now() + DAY)
  l.t.value += DAY + 60000
  l.competitor = null
  await l.worker.cycle()
  assert.equal(l.posted.length, 1)
  l.competitor = 46000
  l.info.settlement = (l.now() + DAY) / 1000
  await l.worker.cycle()
  assert.equal(l.posted.length, 1)
  assert.equal(l.position().unlockAt, l.now() + DAY)
  l.t.value += DAY + 60000
  await l.worker.cycle()
  assert.equal(l.posted.length, 2)
})
test('Рынок упал за неделю. Действуют безубыточность или отдельно заданный убыток', async (t) => {
  for (const allow of [false, true]) {
    const l = await bought(t, { loss: 900, allowLoss: allow })
    await l.sync()
    l.t.value += 7 * DAY + 60000
    l.median = 290
    l.competitor = 28000
    await l.sync()
    assert.equal(l.posted[1].a.price, allow ? 32334 : 33334)
    assert.equal(l.position().lossRisk, allow ? 900 : 0)
    assert.equal(l.position().marketExit, 27550)
  }
})
test('Неделя продаж. Разброс цен и малый объём снижают прогноз. Заявка по имени его не повышает', (t) => {
  const l = laboratory(t, 'STEAM'),
    c = l.activate()
  const quote = (n, swing = 0) => {
    const data = {
      id: 1234,
      sales7d: { RUB: n },
      format: ['timestamp', 'price_rub', 'price_usd', 'price_eur', 'phase'],
      history: Array.from({ length: n }, (_, i) => [
        l.now() / 1000 - 60 - Math.floor((i * 603000) / n),
        450 + (i % 2 === 0 ? swing : -swing),
        1,
        1,
        ''
      ])
    }
    const h = summarizeHistory({ time: l.now() / 1000, data }, '1234', l.lot.name, l.now())
    return plan({ ...l.lot, bid: 900000 }, h, 46000, c, l.now())
  }
  const steady = quote(140),
    volatile = quote(140, 90),
    slow = quote(20)
  assert.equal(steady.gross, 40500)
  assert.equal(steady.stress, 2805)
  assert.ok(volatile.gross < steady.gross)
  assert.ok(!volatile.pass)
  assert.ok(slow.gross < steady.gross)
  assert.ok(slow.capitalDays > steady.capitalDays)
  assert.ok(steady.capitalDays >= 15)
  assert.ok(volatile.volatility > 0)
})
test('Отмена покупки после получения. Нужен возврат прежнему владельцу и подтверждённый возврат денег', async (t) => {
  const l = await bought(t)
  await l.sync()
  l.t.value += DAY
  for (const x of [l.info, l.ops[0]]) {
    x.stage = '5'
    x.causer = 'seller'
  }
  l.cash = 1000
  await l.sync()
  assert.equal(l.position().state, 'review')
  assert.equal(stats(l).available, 60000)
  l.inventory = []
  l.steamHistory[0].status = 6
  l.steamHistory[0].assets_received[0].rollback_new_assetid = '9999'
  l.cash = 700
  await l.sync()
  assert.equal(l.position().state, 'review')
  l.cash = 1000
  await l.sync()
  assert.equal(l.position().state, 'refund')
  assert.equal(l.position().reversal.returnedTo, 'previous')
  assert.equal(l.position().reversal.cashVerified, true)
  assert.equal(stats(l).available, 90000)
})
test('Отмена продажи. Проверяются новый ID возврата владельцу, удержание и компенсация. Повторного выставления нет', async (t) => {
  const l = await listed(t)
  transfer(l)
  await l.sync()
  const sale = l.ops[1]
  Object.assign(sale, {
    stage: '5',
    causer: 'buyer',
    refund: { seller: { refund_id: '75', amount: 6412, currency: 'RUB' } }
  })
  l.steamHistory.unshift({
    tradeid: '333',
    time_init: l.now() / 1000,
    status: 6,
    assets_given: [
      {
        appid: 730,
        contextid: '2',
        assetid: '888',
        amount: '1',
        classid: '10',
        instanceid: '0',
        rollback_new_assetid: '955',
        rollback_new_contextid: '2'
      }
    ]
  })
  l.inventory = [
    { id: '333', market_hash_name: l.lot.name, classid: '10', instanceid: '0', tradable: true }
  ]
  l.hold = 0
  await l.sync()
  assert.equal(l.position().state, 'review')
  assert.equal(l.position().reversal.returnedTo, 'unknown')
  l.inventory[0].id = '955'
  await l.sync()
  assert.equal(l.position().reversal.cashVerified, false)
  l.cash = 764.12
  l.restart()
  await l.sync()
  const p = l.position()
  assert.equal(p.reversal.returnedTo, 'owner')
  assert.equal(p.reversal.asset, '955')
  assert.equal(p.reversal.compensation, 6412)
  assert.equal(p.reversal.cashVerified, true)
  assert.equal(stats(l).actual, 0)
  assert.equal(stats(l).invested, 30000)
  assert.equal(l.posted.length, 2)
  assert.match(await card(l), /возвращён вам/i)
})
test('Время принятого оффера Steam используется при точном совпадении, более поздняя проверка не сдвигает дату', async (t) => {
  const l = laboratory(t, 'STEAM')
  l.activate()
  await l.buy()
  l.info.trade_id = '45678'
  await l.sync()
  l.t.value += 99000
  l.receive()
  const accepted = l.now() + 9000
  l.t.value += 65000
  const offer = {
    tradeofferid: '45678',
    tradeid: '99999',
    time_updated: accepted / 1000,
    trade_offer_state: 3
  }
  l.pages = (q) => (q.tradeofferid ? { response: { offer } } : { response: { trades: l.steamHistory } })
  await assert.rejects(l.sync(), /оффер/)
  assert.equal(l.position().receivedAt, undefined)
  offer.tradeid = '98765'
  l.info.trade_id = null
  await l.sync()
  l.restart()
  assert.equal(l.position().receiptSource, 'offer')
  assert.equal(l.position().receivedAt, accepted)
  assert.equal(l.position().unlockAt, accepted + 7 * DAY)
  assert.match(await card(l), new RegExp('Получен ' + samara(accepted)))
})
test('До покупки в карточке есть объём, срок, прогноз после защиты и стресс чистой разницы', (t) => {
  const l = laboratory(t, 'STEAM')
  l.activate()
  const ui = mobile({ api: l.api, j: l.j, worker: l.worker, now: l.now, state: () => l.search })
  const m = ui.decorate({
    text: l.lot.name,
    reply_markup: { inline_keyboard: [[{ text: 'Ещё раз', callback_data: 'again:1000' }]] }
  })
  assert.match(m.text, /38 продаж · разброс 0,00%/)
  assert.match(m.text, /После разблокировки ориентир 405,00 ₽/)
  assert.match(m.text, /15–16 дн/)
  assert.match(m.text, /ещё на 10% 28,05 ₽/)
})
test('Баланс до срока, частичное зачисление и лишнее поступление не подтверждают прибыль', async (t) => {
  const l = await listed(t)
  const amount = transfer(l)
  await l.sync()
  const due = l.position().creditDue
  l.ops[1].settlement = 0
  l.t.value += 7 * DAY + 1000
  l.cash = 700 + amount / 100
  l.hold = 0
  await l.sync()
  assert.equal(l.position().creditDue, due)
  assert.equal(l.position().state, 'settling')
  l.t.value = due
  for (const [delta, hold] of [
    [-1, 0],
    [0, 1],
    [1, 0],
    [0, amount]
  ]) {
    l.cash = (70000 + amount + delta) / 100
    l.hold = hold / 100
    await l.sync()
    assert.equal(stats(l).actual, 0)
    assert.equal(stats(l).invested, 30000)
    assert.equal(l.position().state, 'settling')
  }
  l.hold = 0
  delete l.ops[1].settlement
  await l.sync()
  assert.equal(l.position().state, 'settling')
  l.ops[1].settlement = 0
  await l.sync()
  assert.equal(l.position().result, amount - 30000)
})
test('Две одновременные продажи. Одного зачисления недостаточно для неоднозначной пары', async (t) => {
  const l = await listed(t)
  const amount = transfer(l),
    p = l.position()
  await l.sync()
  const first = l.position()
  const second = l.j.reserve({
    c: l.j.config(),
    lot: { ...l.lot, id: '1001', name: 'Series 1 Case' },
    quote: { cost: 30000, gross: p.ask, diff: amount - 30000, pass: true },
    prior: [],
    cash: 70000,
    custom: 'another'
  })
  const q = l.j.update(second, {
    state: 'settling',
    asset: '889',
    listing: '2001',
    paid: 30000,
    ask: p.ask,
    proposed: null,
    reserve: 0,
    pending: null,
    unknown: false,
    creditDue: first.creditDue,
    pendingCredit: amount,
    transferredAt: l.now(),
    saleBase: first.saleBase
  })
  const other = { market_hash_name: q.lot.name }
  l.ops.push(
    { ...l.ops[0], ...other, custom_id: q.custom, item_id: '1001' },
    { ...l.ops[1], ...other, item_id: '2001' }
  )
  l.cash = (40000 + amount) / 100
  l.hold = 0
  l.t.value += 8 * DAY
  l.j.stop()
  await l.worker.cycle([])
  assert.equal(stats(l).actual, 0)
  assert.equal(stats(l).invested, 60000)
  l.cash = (40000 + amount * 2) / 100
  await l.worker.cycle([])
  assert.equal(stats(l).actual, 2 * (amount - 30000))
  assert.equal(stats(l).invested, 0)
  assert.equal(stats(l).available, 90000)
})
test('После отката к прежнему формату позиция без новой точки отсчёта сверяется по остатку перед покупкой', async (t) => {
  const l = await listed(t)
  l.j.update(l.position(), { walletBase: undefined, saleBase: undefined })
  const amount = transfer(l)
  await l.sync()
  l.t.value += 8 * DAY
  l.cash = (70000 + amount) / 100
  l.hold = 0
  await l.sync()
  assert.equal(l.position().state, 'closed')
})
test('Возврат с удержанным штрафом. Расхождение в копейку сохраняет вложение, подтверждение уменьшает дневной и общий лимиты', async (t) => {
  const l = await bought(t)
  await l.sync()
  l.inventory = []
  l.steamHistory[0].status = 6
  l.steamHistory[0].assets_received[0].rollback_new_assetid = '444'
  for (const [row, multiplier] of [
    [l.ops[0], 100],
    [l.info, 1]
  ]) {
    row.stage = '5'
    row.causer = 'buyer'
    row.refund = {
      seller: { currency: 'RUB', refund_id: '5555', amount: 45 * multiplier },
      market: { currency: 'RUB', refund_id: '5556', amount: 30 * multiplier }
    }
  }
  l.cash = 924.99
  await l.sync()
  assert.equal(l.position().state, 'review')
  assert.equal(stats(l).actual, 0)
  assert.equal(stats(l).invested, 30000)
  l.cash = 925
  await l.sync()
  assert.equal(l.position().state, 'refund')
  assert.equal(stats(l).actual, -7500)
  assert.equal(stats(l).loss, 7500)
  assert.equal(stats(l).available, 82500)
  l.restart()
  assert.equal(stats(l).actual, -7500)
})
