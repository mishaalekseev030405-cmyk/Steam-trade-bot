import test from 'node:test'
import assert from 'node:assert/strict'
import { summarizeHistory, estimate, breakEvenKop } from '../tgcloud/lib/estimate.js'
import { defaults } from '../tgcloud/lib/rules.js'

const t = 1797500000000
const l = { name: 'Prisma Case', id: '17', price: 30000, currency: 'RUB', key: '123_0', at: t - 3000 }
function make(prices = Array(21).fill(420)) {
  const ts = t / 1000 - 60
  return {
    time: ts,
    data: {
      id: 39,
      format: ['timestamp', 'price_rub', 'price_usd', 'price_eur'],
      sales7d: { RUB: prices.length },
      history: prices.map((x, i) => [ts - i * 20000, x, 12, 10])
    }
  }
}
const history = (d = make()) => summarizeHistory(d, 39, l.name, t)
const h = history()
const run = (lot = {}, hist = {}, f = {}, opts = {}) =>
  estimate({ ...l, ...lot }, { ...h, ...hist }, { ...defaults, ...f }, t, opts)

test('Оценка не выдаёт исторические цифры за заявку', () => {
  const x = run()
  assert.equal(x.kind, 'history')
  assert.equal(x.eligible, true)
  assert.deepEqual(
    [x.gross, x.fee, x.net, x.diff, x.breakEven, x.stressDiff],
    [39900, 3990, 35910, 5910, 33334, 2319]
  )
  assert.equal(x.roiPct, 19.7)
  for (const key of ['bid', 'bidKey', 'ok', 'volume', 'profit']) assert.equal(key in x, false)
})
test('Свежие продажи дешевле недели и выброс', () => {
  const d = make([380, 380, 380, 380, 380, ...Array(15).fill(420), 999999])
  const s = history(d)
  assert.deepEqual([s.median24, s.median7], [38000, 42000])
  assert.equal(run({}, s).diff, 2490)
  assert.equal(run({}, s).eligible, false)
})
test('Конкурент ограничивает сценарий, допрасходы учитываются', () => {
  const q = run({}, {}, { buyCost: 100, sellCost: 200 }, { otherAsk: 38000 })
  assert.deepEqual([q.gross, q.fee, q.diff, q.eligible], [37999, 3800, 3899, false])
})
test('Ровно порог и на копейку ниже, нельзя округлять до сравнения', () => {
  const a = run({ price: 50000 }, { median24: 61112, median7: 61112 }, {}, { reserveBp: 0 })
  const b = run({ price: 50000 }, { median24: 61111, median7: 61111 }, {}, { reserveBp: 0 })
  assert.deepEqual([a.diff, a.eligible, b.diff, b.eligible], [5000, true, 4999, false])
})
test('Недостаточная история, разные имена и неподтверждённые варианты', () => {
  for (const patch of [
    { sales: 19 },
    { days: 2 },
    { n: 9 },
    { name: 'Clutch Case' },
    { latest: t - 2 * 86400000 - 1 },
    { at: t + 1 },
    { at: t - 10800001 }
  ])
    assert.equal(run({}, patch).eligible, false)
  for (const patch of [
    { phase: 'P2' },
    { currency: 'USD' },
    { at: t - 300001 },
    { price: 4999 },
    { tradableAt: t + 1 },
    { realInstance: '4' }
  ])
    assert.equal(run(patch).eligible, false)
})
test('Данные другой истории и нечисловая цена не попадают в расчёт', () => {
  const a = make()
  a.data.id = 40
  assert.equal(history(a), null)
  const b = make()
  b.data.history.push([b.time, 'не число', 500, 500], [b.time + 1, 333], [b.time - 8 * 86400, 444])
  assert.equal(history(b).n, 21)
})
test('Меньше 3 суточных сделок и комиссия', () => {
  assert.equal(run({}, { n24: 2, median24: 500 }).thinDay, true)
  assert.equal(breakEvenKop(30000, 0, 1000), 33334)
  assert.equal(breakEvenKop(30000, 0, 10000), null)
  assert.equal(run({}, {}, { fee: 10000 }).eligible, false)
})
test('Минимальная безубыточная цена выдерживает округление комиссии', () => {
  for (const cost of [1, 9, 10, 101, 30000, 50001])
    for (const fee of [0, 1, 350, 1000, 3333, 9999]) {
      const p = breakEvenKop(cost, 17, fee)
      const net = (x) => x - Math.ceil((x * fee) / 10000) - 17
      assert.ok(net(p) >= cost)
      assert.ok(net(p - 1) < cost)
    }
})
