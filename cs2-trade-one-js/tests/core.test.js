import test from 'node:test'
import assert from 'node:assert/strict'
import {
  defaults,
  evaluate,
  settings,
  parseAmount,
  classify,
  order,
  sale,
  report,
  wallet,
  csv
} from '../src/core/rules.js'
import { demo, names } from '../src/market/demo.js'
const time = Date.UTC(2026, 11, 17)
const lot = (await demo.read([names[0]], { now: time, frame: 0 })).lots[0]

for (const [price, bid, sales, fee, profit, pass, custom] of [
  [30000, 40000, 37, 4000, 6000, true],
  [30000, 38000, 37, 3800, 4200, false],
  [40000, 50000, 20, 5000, 5000, true],
  [40000, 50000, 19, 5000, 5000, false],
  [50000, 61111, 30, 6112, 4999, false],
  [50000, 61112, 30, 6112, 5000, true],
  [30000, 36000, 37, 3600, 2400, false, { profit: 100 }],
  [4999, 40000, 37, 4000, 31001, false],
  [5000, 40000, 37, 4000, 31000, true],
  [50000, 70000, 37, 7000, 13000, true],
  [50001, 70000, 37, 7000, 12999, false],
  [30000, 33600, 37, 0, 3600, true, { profit: 1, fee: 0, roi: 0 }],
  [30000, 33599, 37, 0, 3599, false, { profit: 1, fee: 0, roi: 0 }],
  [30000, 40000, 37, 4000, 5500, true, { buyCost: 200, sellCost: 300 }],
  [49999, 54998, 37, 0, 4999, false, { profit: 1, fee: 0, ratio: 100 }]
])
  test('Отбор в копейках ' + [price, bid, sales, profit, pass], () => {
    const result = evaluate({ ...lot, price, bid, sales }, { ...defaults, ...custom }, time)
    assert.equal(result.fee, fee)
    assert.equal(result.profit, profit)
    assert.equal(result.ok, pass)
  })
test('Фиксированная точность', () => {
  assert.equal(parseAmount('300,09'), 30009)
  assert.equal(parseAmount('300.9'), 30090)
  for (const x of [
    '',
    '-1',
    '1e2',
    '0.001',
    NaN,
    Infinity,
    '999999999999999999',
    '0xff',
    '1.2.3',
    {},
    null
  ])
    assert.throws(() => parseAmount(x))
})
test('Границы настроек и целостность диапазона', () => {
  for (const [k, v] of [
    ['min', '501'],
    ['max', '49'],
    ['slots', '1.2'],
    ['batch', '21'],
    ['fee', '100'],
    ['fee', '-1'],
    ['roi', '101'],
    ['interval', '0'],
    ['unknown', '4']
  ])
    assert.throws(() => settings(defaults, k, v))
  assert.equal(settings(defaults, 'ratio', '1,12').ratio, 112)
  assert.equal(settings(defaults, 'fee', '12.45').fee, 1245)
})
for (const [k, v] of Object.entries({
  currency: 'USD',
  bid: 0,
  price: NaN,
  at: time - 300001,
  bidAt: time + 1,
  statsAt: time - 10800001,
  sales: -1,
  id: 2,
  bidKey: '999_0',
  bidName: 'Souvenir ' + names[0],
  phase: 'Ruby',
  ambiguous: true,
  realInstance: '345678',
  tradableAt: -1
}))
  test('Исключить ' + k, () => {
    assert.equal(evaluate({ ...lot, [k]: v }, defaults, time).ok, false)
  })
test('Данные на границе срока ещё применимы', () => {
  assert.ok(evaluate({ ...lot, at: time - 300000, statsAt: time - 10800000 }, defaults, time).ok)
})
test('Износ, варианты, кейс и надбавки', () => {
  for (const n of [
    'Doppler',
    'Fade',
    'Heat Treated',
    'Case Hardened',
    'Blue Gem',
    'Gamma Doppler',
    'Slaughter'
  ])
    assert.equal(classify('AK-47 | ' + n + ' (Factory New)'), null)
  assert.equal(classify('AK-47 | Slate'), null)
  assert.equal(classify('Prisma Case'), 'case')
  for (const bidName of [names[0].replace('Field-Tested', 'Factory New'), 'StatTrak™ ' + names[0]])
    assert.ok(!evaluate({ ...lot, bidName }, defaults, time).ok)
  assert.ok(!sale({ ...lot, tradableAt: time + 1 }, defaults, time).ok)
})
test('Приоритет прибыли, ликвидности и ID', () => {
  const rows = [
    [100, 10, '4'],
    [99, 13, '3'],
    [100, 20, '2'],
    [100, 20, '1']
  ].map(([profit, sales, id]) => ({ profit, sales, id }))
  assert.deepEqual(
    rows.sort(order).map((x) => x.id),
    ['1', '2', '4', '3']
  )
})
test('Период с полуночи Самары, без открытых позиций', () => {
  const state = {
    cash: 276000,
    positions: [{ cost: 30000 }],
    pending: null,
    settings: defaults,
    history: [
      { type: 'sell', time: time - 5 * 3600000, profit: -7500, cost: 30000, fee: 2500 },
      { type: 'sell', time, profit: 6000, cost: 30000, fee: 4000 },
      { type: 'buy', time }
    ]
  }
  assert.equal(report(state, time, 1).profit, 6000)
  assert.equal(report(state, time, 0).average, -2.5)
  assert.equal(wallet(state).available, 270000)
})
test('CSV не выполняет формулы и удваивает кавычки', () => {
  const s = csv([{ time, type: 'buy', name: ' =1;"1"\n' }])
  assert.match(s, /"' =1;""1""/)
})
test('Учебный источник воспроизводит смену рынка и частичный отказ', async () => {
  assert.ok(new Set(names).size >= 30)
  const data = await Promise.all([0, 1, 2, 3].map((frame) => demo.read(names, { now: time, frame })))
  assert.equal(lot.id, '1001')
  assert.equal(lot.price, 30000)
  assert.equal(lot.bid, 40000)
  assert.equal(lot.sales, 37)
  assert.ok(data[1].lots[0].price < lot.price)
  assert.equal(data[2].lots[0].bid, 0)
  assert.ok(!data[3].lots.some((x) => x.id === '1001'))
  assert.ok(data[0].issues.length)
})
test('Серийные названия кейсов без износа', () => {
  assert.equal(classify('CS:GO Weapon Case 2'), 'case')
})
test('Несогласованный износ по float и неподтверждённая надбавка', () => {
  for (const raw of [
    { float: '0.03' },
    { float: '1.2' },
    { float: '-0.1' },
    { premium: true },
    { float: 'abc' }
  ])
    assert.equal(evaluate({ ...lot, ...raw }, defaults, time).ok, false)
  assert.ok(evaluate({ ...lot, float: '0.15' }, defaults, time).ok)
})
