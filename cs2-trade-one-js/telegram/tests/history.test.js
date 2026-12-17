import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, row, name, file } from './lab.js'
import { summarizeHistory, estimate } from '../tgcloud/lib/estimate.js'
import { defaults } from '../tgcloud/lib/rules.js'
import { views } from '../tgcloud/lib/market.js'
const format = ['timestamp', 'price_rub', 'price_usd', 'price_eur', 'phase']
export function series(r, id, price = 420, n = 37) {
  const time = r.now() / 1000 - 60
  return {
    time,
    data: {
      id: Number(id),
      format: [...format],
      sales7d: { RUB: n },
      history: Array.from({ length: n }, (_, i) => [time - i * 15000, price, 3, 2, ''])
    }
  }
}
function example(parts = [[row(0)]]) {
  const r = lab(parts)
  r.orders.items = [{ price: 470, volume: 2, market_hash_name: name(0) }]
  r.fixtures['v2/full-history/1000'] = series(r, 1000)
  return r
}
async function scan(r) {
  await r.go('/start')
  await r.flush()
  return r.results()
}
test('Именная цена не создаёт bid. Оценка, расходы, карточка, повторная сверка, исчезновение', async () => {
  const r = example(),
    v = await scan(r)
  assert.deepEqual([v.history.length, v.found.length, v.raw.length], [1, 0, 0])
  const q = v.history[0]
  for (const k of ['bid', 'volume', 'bidKey', 'ok', 'profit']) assert.equal(k in q, false)
  assert.deepEqual(
    [q.scenario.gross, q.scenario.diff, q.scenario.breakEven, q.scenario.stressDiff],
    [39900, 5910, 33334, 2319]
  )
  const card = await r.go('item:1000:history:0:30000')
  for (const re of [
    /Оценка по прошлым продажам\. Покупатель не подтверждён/,
    /399 ₽/,
    /359,10 ₽/,
    /59,10 ₽/,
    /19,7%/,
    /333,34 ₽/,
    /23,19 ₽/,
    /420 ₽/,
    /37/,
    /Ориентир по имени/
  ])
    assert.match(card.text, re)
  assert.match((await r.go('found')).text, /По истории/)
  await r.go('again:1000:30000')
  await r.flush()
  assert.equal((await r.results()).history.length, 1)
  r.parts[0].length = 0
  await r.go('again:1000:30000')
  await r.flush()
  assert.equal((await r.results()).history.length, 0)
  assert.match((await r.go('status')).text, /не подтверждён/i)
})
test('Конкурент из той же или другой части, равные цены, дубли и конфликт ID', async () => {
  for (const ask of [38000, 30000, 44500]) {
    const second = ['2000', ask, name(0), 10, 0, 0, '']
    for (const parts of [[[row(0), second]], [[second], [row(0)]]]) {
      const r = example(parts)
      r.fixtures['v2/full-history/all'].history[name(0)] = 1000
      const v = await scan(r)
      assert.equal(v.history.length, ask === 44500 ? 1 : 0)
      const q = [...v.history, ...v.raw].find((l) => l.id === '1000')
      assert.equal(q.scenario.gross, Math.min(39900, ask - 1))
      if (ask === 38000) assert.equal(q.scenario.diff, 4199)
      assert.equal(r.calls.filter((x) => x.endsWith('/1000')).length, 1)
    }
  }
  const dup = await scan(example([[row(0)], [row(0)]]))
  assert.equal(dup.history.length, 1)
  assert.equal(dup.history[0].scenario.otherAsk, null)
  const conflict = await scan(example([[row(0)], [row(0, 32000)]]))
  assert.equal(conflict.history.length, 0)
})
test('История не вытесняет точную заявку. Устаревший лот, фильтр, ограничение и старый кэш', async () => {
  const r = example()
  r.orders.items = { '10_0': { market_hash_name: name(0), buy_order: 400, volume: 1 } }
  await r.db.history('1000', { sales: 37, statsAt: r.now() })
  const v = await scan(r)
  assert.equal(v.history.length, 0)
  assert.equal(v.found[0].profit, 6000)
  const r2 = example()
  await r2.db.history('1000', { sales: 37, statsAt: r2.now() })
  assert.equal((await scan(r2)).history.length, 1)
  const s = await r2.db.get()
  assert.equal(views({ ...s, f: { ...s.f, profit: 6000 } }, r2.now()).history.length, 0)
  r2.add(300000)
  assert.match((await r2.go('item:1000:history:0:30000')).text, /устарел/)
})
test('История не используется при подмене колонок, валюты, износа, фазы или ID', () => {
  const r = example(),
    h = series(r, 1000)
  for (const patch of [
    { format: ['timestamp', 'price_usd', 'price_rub', 'price_eur', 'phase'] },
    { market_hash_name: name(1) },
    { currency: 'USD' },
    { id: 5 },
    { history: h.data.history.map((x) => [...x.slice(0, 4), 'P2']) },
    { format: undefined }
  ]) {
    assert.equal(summarizeHistory({ ...h, data: { ...h.data, ...patch } }, 1000, name(0), r.now()), null)
  }
  const d = series(r, 1000)
  d.data.history.push(d.data.history[0], [d.time, 0, 500, 500, ''])
  const summary = summarizeHistory(d, 1000, name(0), r.now())
  assert.equal(summary.n, 38)
  assert.equal(summary.sales, 37)
  const l = { id: '9', name: name(0), key: '1_0', price: 30000, currency: 'RUB', at: r.now() }
  assert.equal(estimate(l, { ...summary, sales: 19 }, defaults, r.now()).eligible, false)
  assert.equal(estimate(l, { ...summary, sales: 20 }, defaults, r.now()).eligible, true)
})
test('Отказ истории оставляет лот с причиной. Одинаковое время двух продаж допустимо', async () => {
  const r = example()
  delete r.fixtures['v2/full-history/1000'].data.history
  const v = await scan(r)
  assert.equal(v.raw.length, 1)
  assert.equal(v.history.length + v.found.length, 0)
  assert.match((await r.go('item:1000:raw:0')).text, /истори|продаж/i)
})
