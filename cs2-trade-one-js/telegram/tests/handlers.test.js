import { registerHooks } from 'node:module'
import assert from 'node:assert/strict'
import test from 'node:test'
import { lab, row } from './lab.js'
const market = lab([[row(0), row(1)]]),
  outputs = [],
  acks = []
const sdk = {
  api: {
    async sendMessage(m) {
      outputs.push(m)
    },
    async editMessageText(m) {
      outputs.push(m)
    },
    async answerCallbackQuery(q) {
      acks.push(q.callback_query_id)
    }
  },
  kv: market.kv,
  tasks: { enqueue: market.env.enqueue },
  fetch: market.env.fetcher
}
globalThis.__sdk = sdk
const hooks = registerHooks({
  resolve(id, context, next) {
    if (id === 'sdk')
      return {
        url: 'data:text/javascript,export const {kv,api,tasks,fetch}=globalThis.__sdk',
        shortCircuit: true
      }
    if (id.endsWith('/owner.js'))
      return { url: 'data:text/javascript,export const owner="7"', shortCircuit: true }
    return next(id, context)
  }
})
const message = (await import('../tgcloud/handlers/message.js')).default
const callback = (await import('../tgcloud/handlers/callback_query.js')).default
const task = (await import('../tgcloud/tasks/scan.js')).default
hooks.deregister()
test('Обработчики Telegram. Дубли событий, тихий фон, два запуска по расписанию, кнопки, ручная проверка на паузе', async (t) => {
  t.mock.method(Date, 'now', market.now)
  const m = { chat: { id: 7, type: 'private' }, from: { id: 7 }, text: '/start', message_id: 77 }
  const group = { ...m, chat: { ...m.chat, type: 'group' } }
  for (const x of [group, { ...m, from: { id: 8 } }, { ...m, chat: { ...m.chat, id: 9 } }]) {
    await message(x)
    await callback({ from: x.from, id: '77', message: x, data: 'home' })
  }
  assert.equal(acks.length + outputs.length + market.kv.map.size, 0)
  let uid = 81
  const ctx = () => ({ update: { update_id: ++uid } })
  const launch = ctx()
  await Promise.all([message(m, launch), message(m, launch)])
  assert.equal(outputs.length, 1)
  assert.equal(market.queue.length, 1)
  assert.match(outputs[0].text, /в очереди/)
  assert.equal(market.calls.length, 0)
  const drain = async () => {
    let n = 0
    const snapshot = [acks.length, outputs.length]
    while (market.queue.length) {
      const { input, delay } = market.queue.shift()
      market.add(delay * 1000)
      assert.ok(n++ < 40)
      await Promise.all([task(input), task(input)])
    }
    assert.deepEqual([acks.length, outputs.length], snapshot)
  }
  const schedule = () => ({
    task: { schedule: { name: 'market-scan', time: Math.floor(market.now() / 1000) } }
  })
  await drain()
  for (let i = 1; i <= 2; i++) {
    market.add(300000)
    market.orders.time = market.manifest.time = Math.floor(market.now() / 1000) - 1
    const tick = schedule()
    await task({}, tick)
    assert.equal(market.queue.length, 1)
    await drain()
    await task({}, tick)
    assert.equal(market.queue.length, 0)
    assert.equal((await market.db.get()).checked, (i + 1) * 2)
  }
  const click = async (re) => {
    const prev = outputs.at(-1),
      count = outputs.length
    const data = prev.reply_markup.inline_keyboard.flat().find((x) => re.test(x.text))?.callback_data
    assert.ok(data, re + ' в ' + prev.text)
    const context = ctx(),
      q = { from: m.from, id: String(uid), message: m, data }
    await callback(q, context)
    await callback(q, context)
    assert.equal(outputs.length, count + 1)
    assert.equal(outputs.at(-1).message_id, 77)
    assert.equal(acks.at(-1), q.id)
  }
  for (const re of [/Статус/, /Обновить/, /Лоты/, /Главная/, /По заявкам/, /Series 0/, /Перепроверить/])
    await click(re)
  await drain()
  for (const re of [/Главная/, /Мой список/, /Добавить/]) await click(re)
  const update = ctx()
  await message({ ...m, text: 'Prisma Case' }, update)
  await message({ ...m, text: 'Prisma Case' }, update)
  assert.deepEqual((await market.db.get()).watch, ['Prisma Case'])
  for (const re of [/Главная/, /Настройки/, /Комиссия/]) await click(re)
  await message({ ...m, text: '11,25' }, ctx())
  assert.equal((await market.db.get()).f.fee, 1125)
  await click(/Главная/)
  await click(/Пауза/)
  await message(m, ctx())
  await task({}, schedule())
  assert.equal(market.queue.length, 0)
  await click(/Проверить сейчас/)
  await drain()
  assert.equal((await market.db.get()).on, false)
  await click(/Главная/)
  await click(/Продолжить/)
  assert.equal(market.queue.length, 1)
  await drain()
  assert.equal((await market.db.get()).on, true)
})
test('Резервная дедупликация по ID кнопки и сообщения при отсутствии update_id', async () => {
  const before = outputs.length
  const m = { chat: { type: 'private', id: 7 }, from: { id: 7 }, text: '/start', message_id: 501 }
  await message(m)
  await message(m)
  const button = { from: m.from, id: '501', message: m, data: 'home' }
  await callback(button)
  await callback(button)
  assert.equal(outputs.length, before + 2)
})
test('Telegram сообщил, что текст не изменился. Повторять отправку не требуется', async (t) => {
  const m = { chat: { type: 'private', id: 7 }, from: { id: 7 }, message_id: 600 }
  const same = { from: m.from, id: '601', message: m, data: 'home' }
  t.mock.method(sdk.api, 'editMessageText', async () => {
    throw Error('message is not modified')
  })
  await callback(same)
})
test('Сквозной путь SDK. Три части, 41 дешевый ID, ценный лот за пределами raw, карточка и перепроверка', async (t) => {
  const last = ['3009', 30000, 'Prisma Case', 718, 0, 0, '']
  const r = lab([Array.from({ length: 41 }, (_, i) => row(i, 5000 + i)), [], [last]])
  r.orders.items = [{ market_hash_name: 'Prisma Case', price: 464, volume: 1 }]
  const time = r.now() / 1000 - 60
  r.fixtures['v2/full-history/3009'] = {
    time,
    data: {
      id: 3009,
      sales7d: { RUB: 37 },
      format: ['timestamp', 'price_rub', 'price_usd', 'price_eur', 'phase'],
      history: Array.from({ length: 37 }, (_, i) => [time - i * 15000, 420, 4, 4, ''])
    }
  }
  t.mock.method(Date, 'now', r.now)
  t.mock.method(sdk.tasks, 'enqueue', r.env.enqueue)
  for (const k of ['get', 'set', 'add', 'compareAndSwap']) t.mock.method(sdk.kv, k, r.kv[k].bind(r.kv))
  const original = market.fixtures
  const prior = { ...original }
  Object.assign(original, r.fixtures)
  t.after(() => {
    for (const k of Object.keys(r.fixtures)) delete original[k]
    Object.assign(original, prior)
  })
  const m = { chat: { type: 'private', id: 7 }, from: { id: 7 }, message_id: 701, text: '/start' }
  let n = 800
  const press = async (re) => {
    const button = outputs
      .at(-1)
      .reply_markup.inline_keyboard.flat()
      .find((b) => re.test(b.text))
    assert.ok(button, re + ' ' + outputs.at(-1).text)
    assert.ok(Buffer.byteLength(button.callback_data) <= 64)
    await callback({ from: m.from, id: String(++n), message: m, data: button.callback_data })
    return outputs.at(-1)
  }
  const drain = async () => {
    let i = 0
    const before = outputs.length
    while (r.queue.length) {
      assert.ok(i++ < 80)
      const { input, delay } = r.queue.shift()
      r.add(delay * 1000)
      await task(input)
      if (i === 1) r.manifest.items.reverse()
    }
    assert.equal(outputs.length, before)
  }
  await message(m)
  await drain()
  await press(/По истории/)
  assert.match((await press(/Prisma/)).text, /59,10 ₽/)
  await press(/Перепроверить/)
  await drain()
  await press(/По истории/)
  await press(/Prisma/)
  last[1] = 31000
  await press(/Перепроверить/)
  await drain()
  assert.match((await press(/Обновить/)).text, /изменилась/)
  assert.equal((await r.results()).history.length, 0)
})
test('Пересланная карточка и пересланная команда не дают доступа', async () => {
  const before = outputs.length
  const m = {
    chat: { type: 'private', id: 7 },
    from: { id: 7 },
    message_id: 1234,
    text: '/start',
    forward_origin: { type: 'user' }
  }
  await message(m)
  await callback({ from: m.from, id: '1919', message: m, data: 'status' })
  assert.equal(outputs.length, before)
})
