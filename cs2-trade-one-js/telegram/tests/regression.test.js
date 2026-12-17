import assert from 'node:assert/strict'
import test from 'node:test'
import { lab, row, file, name } from './lab.js'
import { read, select, match } from '../tgcloud/lib/market.js'
import { defaults } from '../tgcloud/lib/rules.js'
for (const n of [2, 3])
  test('Регрессия двух курсоров • 30 названий, ' + n + ' части, перестановка и перезапуск', async () => {
    const parts = [[row(29)], [row(0)]]
    if (n === 3) parts.push([row(16)])
    const r = lab(parts)
    await r.go('/start')
    await r.db.change((s) => {
      s.scope = 'watch'
      s.watch = Array.from({ length: 30 }, (_, i) => name(i))
      return true
    })
    await r.step()
    r.manifest.items.reverse()
    await r.flush()
    assert.deepEqual(
      (await r.results()).found.map((l) => l.name),
      n === 3 ? [name(0), name(16), name(29)] : [name(0), name(29)]
    )
    assert.equal((await r.db.get()).coverage.seen.length, n)
    assert.equal(r.calls.filter((x) => x.startsWith('full-export/1')).length, n)
  })
test('Свыше 20 имён, очередь доходит до хвоста и применяет статистику ко всем ID', async () => {
  const rows = Array.from({ length: 45 }, (_, i) => row(i))
  rows.push(['9999', 20000, name(44), 54, 0, 0, ''])
  const r = lab([rows])
  await r.go('/start')
  await r.flush()
  assert.equal(new Set(r.calls.filter((x) => /^v2\/full-history\/\d/.test(x))).size, 45)
  assert.ok((await r.results()).found.some((l) => l.id === '9999'))
  assert.equal((await r.db.get()).last.stats, 45)
})
test('Смена времени выгрузки не означает полный проход. Курсор не застревает на нуле', async () => {
  const r = lab([[row(0)], [row(1)], [row(2)]], 1)
  await r.go('/start')
  await r.flush()
  r.manifest.time += 2
  await r.go('scan')
  await r.flush()
  assert.equal((await r.db.get()).coverage.seen.length, 1)
  assert.equal((await r.db.get()).last.part, 1)
  assert.equal((await r.db.get()).rounds, 0)
})
test('Изменение цены при перепроверке снимает старое предложение', async () => {
  const r = lab()
  await r.go('/start')
  await r.flush()
  r.parts[0][0][1] = 31000
  await r.go('again:1000')
  await r.flush()
  assert.equal((await r.results()).found.length, 0)
  assert.match((await r.go('status')).text, /изменилась/i)
})
test('Данные orders по имени и объёму не подтверждают разновидность', async () => {
  const r = lab()
  r.orders.items = [{ price: 400, volume: 4, market_hash_name: name(0) }]
  await r.go('/start')
  await r.flush()
  const v = await r.results()
  assert.equal(v.found.length, 0)
  assert.equal(v.raw[0].hint, 40000)
  assert.match((await r.go('raw')).text, /Лоты/)
  assert.match((await r.go('status')).text, /по имени/)
})
test('Заявка требует живого объёма, цены, RUB, совпадающих класса, варианта и времени', () => {
  const r = lab(),
    lot = { name: name(0), key: '10_0' }
  for (const mismatch of [
    { volume: undefined },
    { volume: 0 },
    { volume: -1 },
    { volume: 1.5 },
    { buy_order: '40.001' },
    { classid: 11, instanceid: 0 },
    { phase: '1' },
    { currency: 'USD' },
    { market_hash_name: 'StatTrak™ ' + name(0) }
  ]) {
    const l = { ...lot }
    match([l], { ...r.orders, items: { '10_0': { ...r.orders.items['10_0'], ...mismatch } } }, r.now())
    assert.ok(!l.bid)
  }
})
test('Перенаправление и лишний размер запрещены до чтения тела', async () => {
  for (const patch of [
    { url: 'https://example.org/' },
    { redirected: true },
    { headers: { get: () => String(31000000) } }
  ]) {
    await assert.rejects(
      read(async () => ({ ok: true, json: async () => ({}), ...patch }), 'full-export/RUB')
    )
  }
})
test('Лоты с неверным износом, идентификатором, временем, валютой и неоднозначной фазой исключены', () => {
  const r = lab(),
    s = { scope: 'all', type: 'all', f: defaults }
  const m = { ...r.manifest, format: [...r.manifest.format, 'float'] }
  const rows = [
    ['1', 10000, 'AK-47 | Slate (Field-Tested)', 1, 0, 0, '', '0.01'],
    ['2', 10000, 'Prisma Case', 2, 3, 7, '', null],
    ['3', 10000, 'Prisma Case', 2, 3, 3, 'Ruby', null]
  ]
  assert.equal(select(rows, m, 0, s, r.now()).lots.length, 0)
  assert.equal(select([row(0)], { ...m, time: m.time + 10 }, 0, s, r.now()).lots.length, 0)
})
