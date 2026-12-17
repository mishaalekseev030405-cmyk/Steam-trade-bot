import test from 'node:test'
import assert from 'node:assert/strict'
import { book, protectedResponse } from '../fixtures/market.js'
import { reader, market, parseSearch, urlFor } from '../src/market/public.js'
import { evaluate, defaults } from '../src/core/rules.js'
function harness(fn) {
  let t = 125000
  const hits = []
  const clock = () => t
  const read = reader({
    clock,
    wait: (ms) => {
      t += ms
    },
    fetcher: async (url, opts) => {
      const key = url.slice(28, -5)
      hits.push({ key, t, opts })
      return fn?.(key, hits.length) ?? Response.json(book[key] ?? {}, { status: book[key] ? 200 : 404 })
    }
  })
  return { hits, read, source: market(read), clock }
}
test('Доступны только методы чтения', () => {
  for (const path of [
    'buy',
    '../buy',
    'items?id=3',
    'https://other.ru',
    'full-export/../buy',
    'v2/full-history/1?',
    'full-export/RUB\n'
  ])
    assert.throws(() => urlFor(path))
  assert.equal(urlFor('v2/full-history/39'), 'https://market.csgo.com/api/v2/full-history/39.json')
})
test('Закрытый формат в копейках, ID строкой', () => {
  const [lot] = parseSearch(protectedResponse)
  assert.equal(lot.price, 12000)
  assert.equal(lot.id, '1234')
  assert.equal(lot.key, '2345_0')
  assert.throws(() => parseSearch({ ...protectedResponse, currency: 'USD' }))
  assert.throws(() =>
    parseSearch({
      ...protectedResponse,
      data: { 'Prisma Case': [{ id: 23, price: 1.1, class: 1, instance: 0 }] }
    })
  )
})
test('Связь конкретного лота, заявки и истории с исходным временем', async () => {
  const { source, hits } = harness()
  assert.deepEqual(await source.catalog(), ['Prisma Case', 'Clutch Case'])
  const r = await source.read(['Prisma Case', 'Clutch Case'], {})
  const [lot] = r.lots
  assert.deepEqual(
    [lot.price, lot.bid, lot.id, lot.sales, lot.at, lot.bidAt, lot.statsAt],
    [30000, 40010, '23', 43, 121000, 123000, 100000]
  )
  assert.ok(evaluate(lot, defaults, 130000).ok)
  assert.ok(r.issues.length)
  assert.equal(hits.filter((h) => h.key.endsWith('/all')).length, 1)
  for (const [i, h] of hits.entries()) {
    if (i) assert.ok(h.t - hits[i - 1].t >= 250)
    assert.equal(h.opts.redirect, 'error')
    assert.equal(h.opts.method, 'GET')
  }
})
test('При недоступности выгрузки остаётся только аналитика', async () => {
  const { source } = harness((k) => (k === 'full-export/RUB' ? new Response('', { status: 403 }) : null))
  const r = await source.read(['Prisma Case'], {})
  assert.equal(r.lots.length, 0)
  assert.equal(r.analytics[0].sales, 43)
  assert.ok(r.issues.includes('Нет доступа к конкретным лотам'))
})
test('429 соблюдает Retry-After и повторяет запрос', async () => {
  const { hits, read } = harness((_, i) =>
    i === 1 ? new Response('', { status: 429, headers: { 'retry-after': '3' } }) : null
  )
  assert.ok((await read('v2/full-history/all')).history)
  assert.equal(hits.length, 2)
  assert.ok(hits[1].t - hits[0].t >= 3000)
})
for (const [title, fn, re, n] of [
  [
    'тайм-аут',
    () => {
      throw new DOMException('timeout', 'TimeoutError')
    },
    /время/i,
    2
  ],
  ['битый JSON', () => new Response('{"x"'), /JSON/, 1],
  ['временный отказ', () => new Response('', { status: 502 }), /502/, 2],
  ['долгий запрет', () => new Response('', { status: 429, headers: { 'retry-after': '80' } }), /429/, 1],
  ['редирект', () => new Response('', { status: 302 }), /302/, 1]
])
  test(title, async () => {
    const { read, hits } = harness(fn)
    await assert.rejects(read('v2/full-history/all'), re)
    assert.equal(hits.length, n)
  })
test('Рублёвая заявка с дробными копейками не считается сигналом', async () => {
  const { source } = harness((k) => {
    if (k.includes('class_instance')) {
      const data = structuredClone(book[k])
      data.items['15_0'].buy_order = 400.001
      return Response.json(data)
    }
  })
  const r = await source.read(['Prisma Case'], {})
  assert.equal(evaluate(r.lots[0], defaults, 130000).ok, false)
})
test('Отклоняет подмену адреса части выгрузки и продолжает читать историю', async () => {
  const { source, hits } = harness((k) =>
    k === 'full-export/RUB' ? Response.json({ ...book[k], items: ['../forbidden.json'] }) : null
  )
  const r = await source.read(['Prisma Case'], {})
  assert.ok(!hits.some((x) => x.key.includes('forbidden')))
  assert.equal(r.lots.length, 0)
  assert.equal(r.analytics[0].sales, 43)
})
test('Принудительное чтение обходит кэш, обычное сохраняет исходное время', async () => {
  const { source, hits } = harness()
  await source.read(['Prisma Case'], {})
  const data = await source.read(['Prisma Case'], {})
  assert.equal(data.lots[0].at, 121000)
  assert.equal(hits.filter((x) => x.key === 'full-export/RUB').length, 1)
  await source.read(['Prisma Case'], { force: true })
  assert.equal(hits.filter((x) => x.key === 'full-export/RUB').length, 2)
})
test('Чтение обрывает оставшуюся очередь при отмене задания', async () => {
  const { source, hits } = harness()
  await assert.rejects(source.read(['Prisma Case'], { canContinue: () => hits.length < 1 }), /отменено/)
  assert.equal(hits.length, 1)
})
