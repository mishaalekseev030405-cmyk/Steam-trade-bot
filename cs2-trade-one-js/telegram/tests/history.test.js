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
test('Архив с несколькими страницами использует один индекс. Хвост и незнакомые названия получают очередь', async () => {
  const parts = [Array.from({ length: 110 }, (_, i) => row(i, 19900))]
  const r = example(parts)
  await r.db.init()
  await r.db.change((s) => {
    s.watch = [name(109)]
    return true
  })
  const seen = () => new Set(r.calls.filter((x) => /history\/\d/.test(x)))
  await r.go('scan')
  await r.flush()
  assert.equal(r.calls.filter((x) => x.endsWith('/all')).length, 1)
  assert.equal((await r.db.get()).last.uniqueNames, 110)
  assert.ok(seen().has('v2/full-history/1109'))
  await r.go('scan')
  await r.flush()
  assert.equal(seen().size, 60)
  // Общая квота не сбрасывается повторным нажатием. Обновляем лоты в новом окне.
  r.add(300000 - (r.now() % 300000))
  r.manifest.time = r.orders.time = r.now() / 1000 - 1
  await r.go('scan')
  await r.flush()
  assert.equal(seen().size, 110)
  assert.ok((await r.db.get()).last.cacheHits > 0)
})
test('Существенное снижение, тёплая история и мой список не закрывают очередь новичкам', async () => {
  const r = example([Array.from({ length: 140 }, (_, i) => row(i))])
  r.manifest.format.push('old_price', 'source')
  for (const l of r.parts[0]) l.push(l[0], 'STEAM')
  r.parts[0].at(-1)[7] = 50000
  await scan(r)
  assert.ok(r.calls.includes('v2/full-history/1139'))
  assert.ok(r.calls.includes('v2/full-history/1000'))
  const num = (await r.db.get()).last
  assert.equal(num.uniqueNames, 140)
  assert.ok(num.stats >= 40)
})
test('Несопоставимые источники и цена ниже диапазона не завышают сценарий. Статистика не заменяет цену лота', async () => {
  const r = example([[row(0), ['2000', 4900, name(0), 10, 0, 0, ''], row(2)]])
  r.manifest.format.push('source')
  r.parts[0][0].push('STEAM')
  r.parts[0][1].push('STEAM')
  r.parts[0][2].push('unverified')
  r.fixtures['v2/full-history/all'].history[name(0)] = 1000
  const v = await scan(r)
  assert.equal(v.history.length, 0)
  assert.equal(v.raw.length, 1)
  assert.equal(v.raw[0].scenario.otherAsk, 4900)
})
test('Конфликт точной заявки в двух частях снимает сигнал без потери соседних ID', async () => {
  const r = lab([[row(0), row(1)], [row(0, 29900)]])
  const v = await scan(r)
  assert.deepEqual(
    v.found.map((x) => x.id),
    ['1001']
  )
  assert.equal(v.raw[0].conflict, true)
})
test('Стресс может быть отрицательным. Точная граница ROI и обе стороны комиссии', () => {
  const r = example(),
    h = summarizeHistory(series(r, 1000), 1000, name(0), r.now())
  const l = { id: '21', key: '1_0', price: 30000, name: name(0), at: r.now(), currency: 'RUB' }
  const f = { ...defaults, profit: 0, fee: 0 }
  const v = (gross, price) =>
    estimate({ ...l, price }, { ...h, median7: gross, median24: gross }, f, r.now(), { reserveBp: 0 })
  assert.equal(v(33000, 30000).eligible, true)
  assert.ok(v(33000, 30000).stressDiff < 0)
  assert.equal(v(33001, 30001).eligible, false)
  assert.equal(v(33001, 30001).roiPct.toFixed(2), '10.00')
})
test('Прежняя пауза, область поиска и пороги переживают обновление, прошлый билет не меняет настройки', async () => {
  const r = example()
  await r.db.init()
  await r.db.change((s) => {
    delete s.historyCursor
    s.on = false
    s.type = 'case'
    s.watch = [name(0)]
    s.scope = 'watch'
    s.f.fee = 900
    return true
  })
  await r.go('/start')
  await r.worker.run()
  assert.equal(r.queue.length, 0)
  await r.go('scan')
  await r.flush()
  const state = await r.db.get()
  assert.deepEqual(
    [state.on, state.scope, state.type, state.f.fee, state.watch],
    [false, 'watch', 'case', 900, [name(0)]]
  )
  assert.equal((await r.results()).history[0].scenario.fee, 3591)
})
test('Смена порогов пересчитывает действующую историю без выдачи старой разницы', async () => {
  const r = example()
  await scan(r)
  await r.go('/set profit 60')
  assert.equal((await r.results()).history.length, 0)
  assert.equal((await r.results()).raw.length, 1)
  await r.go('/set profit 50')
  assert.equal((await r.results()).history[0].scenario.diff, 5910)
  assert.match((await r.go('status')).text, /Разных имён · 1/)
})
test('Медиана округлена вниз. Ноль RUB не заменяется ценой в другой валюте, отказ без format', () => {
  const r = example(),
    x = series(r, 1000, 420, 14)
  for (let i = 0; i < 7; i++) x.data.history[i][1] = 420.01
  x.data.history.push(
    [x.time, 0, 500, 500, ''],
    [x.time + 1, 90000, 0, 0, ''],
    [x.time - 604801, 100, 2, 2, '']
  )
  const h = summarizeHistory(x, 1000, name(0), r.now())
  assert.deepEqual([h.n, h.median7, h.partial], [14, 42000, true])
  delete x.data.format
  x.data.history = x.data.history.map((row) => row.slice(0, 4))
  assert.equal(summarizeHistory(x, 1000, name(0), r.now()), null)
})
test('У одного имени разные classid. Строгий конкурент учитывается только в том же снимке', async () => {
  const r = example([[row(0)], [['3000', 34000, name(0), 11, 0, 0, '']]])
  r.fixtures['v2/full-history/all'].history[name(0)] = 1000
  const v = await scan(r)
  assert.equal(v.history[0].scenario.otherAsk, null)
  const x = example([[row(0)], [['3000', 34000, name(0), 10, 0, 0, '']]])
  x.fixtures['v2/full-history/all'].history[name(0)] = 1000
  await x.go('/start')
  await x.step()
  x.manifest.time += 1
  await x.flush()
  const a = await x.results()
  assert.equal(a.history.length, 0)
  assert.ok(a.raw.filter((l) => l.scenario).every((l) => l.scenario.otherAsk == null))
})
test('12 из 32 частей со свежим индексом читаются с тремя запросами манифеста', async () => {
  const r = lab(Array.from({ length: 32 }, (_, i) => [row(i, 100)]))
  await scan(r)
  const s = await r.db.get()
  assert.equal(s.last.indexReads, 3)
  assert.equal(s.last.parts, 12)
  assert.deepEqual(
    s.coverage.seen,
    Array.from({ length: 12 }, (_, i) => file(i + 20))
  )
  await r.go('scan')
  await r.flush()
  assert.equal((await r.db.get()).coverage.seen.length, 24)
})
test('Старое продолжение 2.0 аннулируется без смены режима', async () => {
  const r = example()
  await r.go('/start')
  await r.db.change((s) => {
    delete s.job.row.historyReasons
    s.on = false
    return true
  })
  await r.flush()
  const state = await r.db.get()
  assert.equal(state.on, false)
  assert.equal(state.job, null)
  assert.equal(r.calls.length, 0)
})
test('Сортировка оценок, по пять записей на страницу, возврат к странице и граница продаж', async () => {
  const r = example([Array.from({ length: 9 }, (_, i) => row(i))])
  for (let i = 0; i < 9; i++)
    r.fixtures['v2/full-history/' + (1000 + i)] = series(
      r,
      1000 + i,
      i === 8 ? 430 : 420,
      i === 7 ? 38 : 37
    )
  const v = await scan(r)
  assert.deepEqual(
    v.history.map((x) => x.id),
    ['1008', '1007', '1000', '1001', '1002', '1003', '1004', '1005', '1006']
  )
  const buttons = (m) => m.reply_markup.inline_keyboard.flat()
  const second = await r.go(
    buttons(await r.go('history')).find((b) => b.text.includes('Далее')).callback_data
  )
  assert.match(second.text, /2\/2/)
  const card = await r.go(buttons(second)[0].callback_data)
  assert.match((await r.go(buttons(card).find((b) => b.text === 'Назад').callback_data)).text, /2\/2/)
  const r2 = lab()
  r2.fixtures['v2/full-history/1000'] = series(r2, 1000, 420, 19)
  assert.match((await scan(r2)).raw[0].reason, /Мало продаж/)
})
test('Страницы длинных имён укладываются в 60 000 байт и переживают разбиение', async () => {
  const { pages, restore } = await import('../tgcloud/lib/candidates.js')
  const r = example(),
    input = Array.from({ length: 900 }, (_, i) => 'и'.repeat(90) + i)
  const ref = await pages(r.db, 'long', input)
  assert.ok(ref.n > 2)
  assert.deepEqual(await restore(r.db, ref), input)
  for (const x of r.kv.map.values()) assert.ok(Buffer.byteLength(JSON.stringify(x)) < 60000)
})
const command = (page, pattern) => {
  const b = page.reply_markup.inline_keyboard.flat().find((x) => pattern.test(x.text))
  assert.ok(b?.callback_data, pattern + ' в ' + page.text)
  assert.ok(Buffer.byteLength(b.callback_data) <= 64)
  return b.callback_data
}
test('Поиск по части названия в кэше проходит тысячи строк без запросов к рынку и добавляет точное имя', async () => {
  const r = example([Array.from({ length: 1100 }, (_, i) => row(i, 5000 + i))])
  await scan(r)
  const before = r.calls.length
  const home = await r.go('home')
  const prompt = await r.go(command(home, /Поиск по названию/))
  assert.match(prompt.text, /Введите/)
  const { action } = await import('../tgcloud/lib/chat.js')
  const response = await action({ db: r.db, worker: r.worker, now: r.now }, 'SERIES 1099', 'message')
  const key = command(response, /1099 Case/)
  const exact = await r.go(key)
  assert.match(exact.text, /Series 1099 Case/)
  const confirm = command(exact, /В мой список/)
  await r.go(confirm)
  assert.deepEqual((await r.db.get()).watch, [name(1099)])
  await r.go('/find Series 1000')
  await r.go(confirm)
  assert.deepEqual((await r.db.get()).watch, [name(1099)])
  const lots = await r.go('/find SERIES')
  const second = await r.go(command(lots, /Далее/))
  const card = await r.go(command(second, /Series/))
  assert.match((await r.go(command(card, /Назад/))).text, /2\//)
  assert.equal(r.calls.length, before)
  r.add(301000)
  assert.match((await r.go('/find Series')).text, /устарел|нет свежих/i)
})
test('Сортировка по точной доходности меняет очередь на экране и возвращается к разнице', async () => {
  const r = example([[row(0), row(1, 10000)]])
  r.fixtures['v2/full-history/1001'] = series(r, 1001, 180)
  await scan(r)
  const initial = await r.go('history')
  assert.match(initial.reply_markup.inline_keyboard[0][0].text, /Series 0/)
  const sorted = await r.go(command(initial, /По доходности/))
  assert.match(sorted.reply_markup.inline_keyboard[0][0].text, /Series 1/)
  assert.match(sorted.reply_markup.inline_keyboard[0][0].text, /%/)
  const back = await r.go(command(sorted, /По разнице/))
  assert.match(back.reply_markup.inline_keyboard[0][0].text, /Series 0/)
})
test('Скрывается только выбранный ID. Прежняя цена и рост остаются скрытыми, снижение возвращает карточку', async () => {
  const r = example()
  await scan(r)
  const card = await r.go('item:1000:history:0:30000')
  const cmd = command(card, /Скрыть до снижения цены/)
  await r.go(cmd)
  assert.equal((await r.results()).history.length, 0)
  for (const [price, expected] of [
    [30000, 0],
    [30500, 0],
    [29999, 1],
    [30000, 1]
  ]) {
    r.parts[0][0][1] = price
    await r.go('scan')
    await r.flush()
    assert.equal((await r.results()).history.length, expected)
  }
  await r.go(cmd)
  assert.equal((await r.results()).history.length, 1)
  await r.go(command(await r.go('item:1000:history:0:30000'), /Скрыть/))
  await r.go(command(await r.go('settings'), /Вернуть скрытые/))
  assert.equal((await r.results()).history.length, 1)
})
test('Разные задания одного снимка учитывают конкурента и при повторной сверке. Новая выгрузка независима', async () => {
  for (const ask of [38000, 29999, 4900]) {
    const r = lab([[row(0)], [['2000', ask, name(0), 10, 0, 0, '']]], 1)
    r.orders.items = [{ price: 470, volume: 2, market_hash_name: name(0) }]
    r.fixtures['v2/full-history/all'].history[name(0)] = 1000
    r.fixtures['v2/full-history/1000'] = series(r, 1000)
    assert.equal((await scan(r)).history.length, 1)
    await r.go('scan')
    await r.flush()
    const v = await r.results()
    assert.equal(v.history.length, 0)
    const updated = v.raw.find((l) => l.id === '1000').scenario
    assert.equal(updated.otherAsk, ask)
    if (ask === 38000) assert.equal(updated.diff, 4199)
    await r.go('again:1000:30000')
    await r.flush()
    assert.equal((await r.results()).history.length, 0)
    r.manifest.time += 1
    await r.go('again:1000:30000')
    await r.flush()
    assert.equal((await r.results()).history[0].scenario.otherAsk, null)
    assert.equal(r.calls.filter((x) => x.endsWith('/1000')).length, 1)
  }
})
test('Уже прочитанный более дешёвый лот ниже диапазона не даёт ложный сигнал в следующем задании', async () => {
  const r = lab([[['2000', 4900, name(0), 10, 0, 0, '']], [row(0)]], 1)
  r.orders.items = []
  r.fixtures['v2/full-history/1000'] = series(r, 1000)
  await scan(r)
  await r.go('scan')
  await r.flush()
  const v = await r.results()
  assert.equal(v.history.length, 0)
  assert.equal(v.raw[0].scenario.otherAsk, 4900)
})
test('Пакетное чтение KV сохраняет порядок имён и обнаруживает пропущенные страницы', async () => {
  const { pages, restore } = await import('../tgcloud/lib/candidates.js')
  const r = example(),
    input = Array.from({ length: 900 }, (_, i) => 'и'.repeat(90) + i)
  const ref = await pages(r.db, 'fast', input)
  const lengths = []
  r.kv.getMany = async (keys, opt) => {
    assert.deepEqual(opt, { consistent: true })
    assert.ok(keys.length <= 100)
    lengths.push(keys.length)
    return Promise.all(keys.map((k) => r.kv.get(k)))
  }
  assert.deepEqual(await restore(r.db, ref), input)
  assert.deepEqual(lengths, [ref.n])
  r.kv.map.delete('cs2:v2:7/page/fast-1')
  assert.equal(await restore(r.db, ref), null)
})
test('Некорректная дешёвая строка в другой валюте не возвращает скрытый лот', async () => {
  const r = example()
  await scan(r)
  await r.go(command(await r.go('item:1000:history:0:30000'), /Скрыть/))
  r.manifest.format.push('currency')
  r.parts[0][0][1] = 20000
  r.parts[0][0].push('USD')
  await r.go('scan')
  await r.flush()
  assert.deepEqual((await r.db.get()).hidden, [['1000', 30000]])
  r.parts[0][0][7] = 'RUB'
  await r.go('scan')
  await r.flush()
  assert.equal((await r.results()).history.length, 1)
})
test('Сортировка по доходности и поиск точной заявки сохраняют тип карточки', async () => {
  const r = lab([[row(0), row(1, 10000)]])
  r.orders.items['11_0'].buy_order = 170
  await scan(r)
  const initial = await r.go('found')
  assert.match(initial.reply_markup.inline_keyboard[0][0].text, /Series 0/)
  const next = await r.go(command(initial, /По доходности/))
  assert.match(next.reply_markup.inline_keyboard[0][0].text, /53%.*Series 1/)
  const lookup = await r.go('/find Series 1')
  const card = await r.go(command(lookup, /100 ₽/))
  assert.match(card.text, /Заявка покупателя/)
  assert.doesNotMatch(card.text, /Оценка по прошлым продажам/)
  assert.match((await r.go(command(card, /Назад/))).text, /Поиск/)
})
test('В «Лотах» показана причина отказа и сумма после учёта конкурента без обещания покупки', async () => {
  const r = example([[row(0), ['2000', 38000, name(0), 10, 0, 0, '']]])
  r.fixtures['v2/full-history/all'].history[name(0)] = 1000
  await scan(r)
  const rejected = await r.go(command(await r.go('raw'), /300 ₽/))
  for (const text of [/Ниже порога/, /379,99 ₽/, /41,99 ₽/, /Покупатель не подтверждён/])
    assert.match(rejected.text, text)
})
test('Если исчезла страница кандидатов, остаются исходный лот и предупреждение без ложной оценки', async () => {
  const r = example()
  const get = r.kv.get.bind(r.kv)
  r.kv.get = async (k, opt) => (k.endsWith('-pool-0') ? null : get(k, opt))
  const v = await scan(r)
  assert.deepEqual([v.history.length, v.found.length, v.raw.length], [0, 0, 1])
  assert.match((await r.go('status')).text, /Очередь статистики устарела/)
  assert.equal(r.calls.filter((x) => x.includes('full-history')).length, 0)
})
test('Два скрытых предложения возвращаются независимо при снижении только одного из них', async () => {
  const r = lab([[row(0), row(1)]])
  await scan(r)
  for (const i of [0, 1]) {
    const item = await r.go(command(await r.go('found'), new RegExp('Series ' + i)))
    await r.go(command(item, /Скрыть/))
  }
  assert.equal((await r.results()).found.length, 0)
  r.parts[0][1][1] = 29999
  await r.go('scan')
  await r.flush()
  assert.deepEqual(
    (await r.results()).found.map((l) => l.id),
    ['1001']
  )
  assert.deepEqual((await r.db.get()).hidden, [['1000', 30000]])
})
