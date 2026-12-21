import test from 'node:test'
import assert from 'node:assert/strict'
import { laboratory } from './lab.mjs'
import { createApp } from './run.mjs'
function phone(t) {
  const l = laboratory(t),
    out = []
  l.kv.set('cs2:v2:7', l.search)
  const app = createApp({ kv: l.kv, now: l.now, exchange: l.api, api: async (m, b) => out.push([m, b]) })
  let seq = 0
  const click = async (data, who = 7, type = 'private', repeat = false) => {
    const update = {
      update_id: ++seq,
      callback_query: {
        id: 'b' + seq,
        from: { id: who, is_bot: false },
        message: { chat: { id: who, type }, message_id: 7 },
        data
      }
    }
    await app.handle(update)
    if (repeat) await app.handle(update)
    return out.at(-1)?.[1]
  }
  const message = async (text) => {
    await app.handle({
      update_id: ++seq,
      message: {
        chat: { id: 7, type: 'private' },
        from: { id: 7, is_bot: false },
        message_id: seq,
        text
      }
    })
    return out.at(-1)?.[1]
  }
  const button = (pattern) => {
    const b = out.at(-1)[1]
    assert.ok(b.text.length <= 4096)
    const list = b.reply_markup.inline_keyboard.flat()
    for (const x of list) if (x.callback_data) assert.ok(Buffer.byteLength(x.callback_data) <= 64)
    const x = list.find((x) => pattern.test(x.text))
    assert.ok(x?.callback_data, pattern + ' в ' + list.map((x) => x.text))
    return x.callback_data
  }
  const press = (pattern) => click(button(pattern))
  return { l, out, app, click, message, button, press }
}
test('Управление с телефона. От установки без покупок до подтверждения, сделки, паузы и стопа', async (t) => {
  const { l, out, app, click, message, button, press } = phone(t)
  await message('/start')
  await press(/^Автоторговля/)
  await app.tradeTick()
  assert.equal(l.posted.length, 0)
  await press(/^Включить/)
  assert.match(out.at(-1)[1].text, /Укажите/)
  await press(/^Лимиты/)
  await press(/Альфаскины/)
  for (const [re, val] of [
    [/Общий бюджет/, '900'],
    [/На покупку/, '400'],
    [/На один вид/, '600'],
    [/Открытых/, '3'],
    [/Предел потерь/, '100'],
    [/Комиссия/, '10']
  ]) {
    await press(re)
    await message(val)
  }
  await press(/Автоторговля/)
  const card = await press(/^Включить/)
  assert.match(card.text, /76561198000000000/)
  assert.match(card.text, /RUB/)
  assert.match(card.text, /900,00/)
  const confirm = button(/Подтверждаю/)
  const n = out.length
  await click(confirm, 8)
  await click(confirm, 7, 'group')
  assert.equal(out.length, n)
  await click(confirm, 7, 'private', true)
  assert.equal(l.j.config().mode, 'run')
  const messages = out.length
  await app.tradeTick()
  await app.tradeTick()
  assert.equal(l.posted.length, 1)
  assert.equal(out.length, messages)
  await press(/Баланс/)
  assert.match(out.at(-1)[1].text, /вложено 300,00/i)
  await press(/Мои сделки/)
  await press(/Получение/)
  assert.match(out.at(-1)[1].text, /Лот 1000/)
  await press(/Автоторговля/)
  await press(/Пауза покупок/)
  assert.equal(l.j.config().mode, 'pause')
  l.receive()
  await app.tradeTick()
  await app.tradeTick()
  await press(/Стоп торговли/)
  assert.equal(l.j.config().mode, 'stop')
  assert.match(out.at(-1)[1].text, /продажа № 2000/)
  await click(confirm)
  assert.equal(l.j.config().mode, 'stop')
  await press(/Итог/)
  assert.match(out.at(-1)[1].text, /Итог закрытых по операциям с расходами 0,00/)
  assert.ok(!JSON.stringify(out).includes('fixture'))
})
test('Старое подтверждение, смена лимита, отдельное право убытка и отказ при смене счёта', async (t) => {
  const { l, click, press, button, message } = phone(t)
  l.j.settings(l.settings)
  await click('t:check')
  const first = button(/Подтверждаю/)
  l.t.value += 121000
  await click(first)
  assert.equal(l.j.config().mode, 'stop')
  await click('t:check')
  const second = button(/Подтверждаю/)
  l.steam = '76561198000000001'
  await click(second)
  assert.equal(l.j.config().mode, 'stop')
  await click('t:limits')
  await press(/Убыток на продажу/)
  await message('10,50')
  await press(/Разрешить убыток/)
  assert.equal(l.j.config().allowLoss, false)
  await press(/Разрешаю/)
  assert.equal(l.j.config().allowLoss, true)
  await press(/Запретить убыток/)
  assert.equal(l.j.config().allowLoss, false)
  assert.equal(l.posted.length, 0)
})
test('Карточка показывает расчёт и действия владельца', async (t) => {
  const { l, click } = phone(t)
  l.j.settings(l.settings)
  const x = await click('item:1000:history:0:30000')
  assert.match(x.text, /Предельная цена входа/)
  assert.match(x.text, /Альфаскины/)
  assert.match(x.text, /безубыточность/)
  assert.match(x.text, /падении ещё на 10%/)
})
test('Стоп в момент сверки исключает выставление даже после успешного ответа API', async (t) => {
  const { l, click } = phone(t)
  l.activate()
  await l.buy()
  l.receive()
  l.before = async (m) => {
    if (m === 'get-money') await click('t:stop')
  }
  await assert.rejects(l.sync(), /режим изменён/)
  assert.equal(l.posted.length, 1)
})
test('Целая цепочка от нового снимка поиска до запроса по ID и подтверждения владения', async (t) => {
  const { fixture } = await import('../scripts/benchmark.js')
  const r = fixture(1)
  const l = laboratory(t),
    out = []
  r.manifest.format.push('source', 'asset')
  r.parts[0][0].push('ALFASKIN', 888)
  const app = createApp({
    kv: l.kv,
    now: r.now,
    exchange: l.api,
    api: async (m, b) => out.push([m, b]),
    fetcher: r.env.fetcher
  })
  l.activate()
  await app.handle({
    update_id: 111,
    message: { from: { id: 7 }, chat: { id: 7, type: 'private' }, text: '/start' }
  })
  for (let n = 0; (await app.state()).job; n++) {
    assert.ok(n < 40)
    r.add(2100)
    l.t.value = r.now()
    await app.step()
  }
  assert.equal((await app.state()).lots[0].offerAsset, '888')
  await app.tradeTick()
  assert.equal(l.posted[0].a.id, '1000')
  l.receive()
  l.offers = []
  await app.tradeTick()
  assert.equal(l.position().asset, '888')
  assert.equal(out.length, 1)
})
