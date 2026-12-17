import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, row, name } from './lab.js'
import { fields } from '../tgcloud/lib/rules.js'
import { action, allowed } from '../tgcloud/lib/chat.js'
const buttons = (v) => v.reply_markup.inline_keyboard.flat()
function data(v, re) {
  const found = buttons(v).find((x) => re.test(x.text))
  assert.ok(found?.callback_data, re + ' в ' + v.text)
  assert.ok(Buffer.byteLength(found.callback_data) <= 64)
  return found.callback_data
}
async function ready(n = 1) {
  const r = lab([Array.from({ length: n }, (_, i) => row(i))])
  r.press = async (v, re) => r.go(data(v, re))
  r.input = (t) => action({ db: r.db, now: r.now, worker: r.worker }, t, 'message')
  await r.go('/start')
  await r.flush()
  return r
}
test('Числовой ID, закрытая конфигурация и отказ при несовпадении личности или чата', () => {
  const chat = { type: 'private', id: 7 }
  for (const test of [
    ['', { id: 7 }, chat],
    ['7', { id: 7 }, { ...chat, id: 6 }],
    ['7', { id: 7 }, { ...chat, type: 'supergroup' }],
    ['7', { id: 7, is_bot: true }, chat],
    ['9007199254740992', { id: 9007199254740992 }, { ...chat, id: 9007199254740992 }]
  ]) {
    assert.equal(allowed(...test), false)
  }
})
test('Навигация по 5, карточка, открытие предмета, назад, добавление и удаление', async () => {
  const r = await ready(11)
  const home = await r.go('home')
  assert.match(home.text, /11/)
  const first = await r.press(home, /По заявкам/)
  assert.equal(buttons(first).filter((x) => x.callback_data?.startsWith('item:')).length, 5)
  const second = await r.press(first, /Далее/)
  assert.match((await r.press(second, /Назад/)).text, /1\s*\/\s*3/)
  const card = await r.press(second, /Series 5/)
  for (const re of [
    /Series 5 Case/,
    /1005/,
    /300 ₽/,
    /400 ₽/,
    /40 ₽/,
    /60 ₽/,
    /360 ₽/,
    /20.*%/,
    /37/,
    /расход/i,
    /неизвестен/
  ])
    assert.match(card.text, re)
  assert.equal(buttons(card).find((x) => x.url).url, 'https://market.csgo.com/ru/Series%205%20Case')
  assert.match((await r.press(card, /Назад/)).text, /2\s*\/\s*3/)
  const watch = await r.press(card, /В мой список/)
  assert.deepEqual((await r.db.get()).watch, [name(5)])
  const scope = await r.press(watch, /Только мой список/)
  assert.equal((await r.db.get()).scope, 'watch')
  await r.press(scope, /Убрать/)
  assert.deepEqual((await r.db.get()).watch, [])
  assert.equal((await r.db.get()).on, false)
})
test('Карточка по имени не обещает доход. Проверка ID и цены не изменяет соседей', async () => {
  const r = lab([[row(0), row(1)]])
  r.orders.items = [{ price: 415.99, volume: 2, market_hash_name: name(0) }]
  await r.go('/start')
  await r.flush()
  const v = await r.go('raw')
  const card = await r.go(data(v, /Series 0/))
  assert.match(card.text, /415,99 ₽/)
  assert.doesNotMatch(card.text, /\+.*₽/)
  const command = data(card, /Перепроверить/)
  assert.ok(command.includes('30000'))
  await r.go(command)
  await r.flush()
  assert.equal((await r.results()).raw.length, 2)
  assert.match((await r.go('status')).text, /ID и цена подтверждены/)
})
test('Все поля с телефона. Ошибка, повтор, отмена и точное имя со знаками', async () => {
  const r = await ready()
  const values = {
    min: '51,23',
    max: '550',
    profit: '50.85',
    roi: '12,01',
    sales: '21',
    limit: '3500',
    ratio: '1,2',
    fee: '11',
    buyCost: '1',
    sellCost: '0.03'
  }
  for (const [key, [label]] of Object.entries(fields)) {
    const s = await r.go('settings')
    const b = buttons(s).find((x) => x.callback_data.startsWith('edit:' + key + '|'))
    assert.ok(b, label)
    const v = await r.go(b.callback_data)
    assert.match(v.text, /Введите/)
    await r.input('-1')
    assert.ok((await r.db.get()).draft)
    await r.input(values[key])
    const state = await r.db.get()
    assert.equal(
      state.f[key],
      Math.round(Number(values[key].replace(',', '.')) * (key === 'sales' ? 1 : 100))
    )
    assert.equal(state.draft, '')
    assert.equal(state.lots.length, 0)
  }
  const edit = await r.press(await r.go('watch'), /Добавить/)
  await r.press(edit, /Отмена/)
  assert.equal((await r.db.get()).draft, '')
  await r.press(await r.go('watch'), /Добавить/)
  const skin = 'StatTrak™ AK-47 | Slate (Field-Tested)'
  await r.input(skin)
  assert.deepEqual((await r.db.get()).watch, [skin])
  for (const [label, kind] of [
    [/Кейсы/, 'case'],
    [/Скины/, 'skin'],
    [/Все/, 'all']
  ]) {
    await r.press(await r.go('settings'), label)
    assert.equal((await r.db.get()).type, kind)
  }
})
test('Повтор старой кнопки и произвольный текст не меняют режим', async () => {
  const r = await ready()
  const pause = data(await r.go('home'), /Пауза/)
  const resume = data(await r.go(pause), /Продолжить/)
  await r.go(resume)
  await r.go(pause)
  await r.input('pause')
  assert.equal((await r.db.get()).on, true)
  await r.go('pause')
  await r.go(resume)
  assert.equal((await r.db.get()).on, false)
})
test('Давность, текущие ошибки, причины, следующая попытка и время Самары', async () => {
  const r = await ready()
  r.add(305000)
  r.fixtures['full-export/RUB'] = 503
  await r.go('scan')
  await r.flush()
  const { text } = await r.go('status')
  for (const p of [/устарел/i, /503/, /Самар/, /Следующ/, /проверено/i, /Источник недоступен/i])
    assert.match(text, p)
  assert.doesNotMatch((await r.go('found')).text, /Свежих находок • 1/)
})
test('Возврат к каталогу, удаление по точному имени, прокрутка списка и автоотмена старых настроек', async () => {
  const r = await ready()
  for (let i = 0; i < 7; i++) await r.go('/add ' + name(i))
  const screen = await r.press(await r.go('watch'), /Далее/)
  assert.match(screen.text, /Series 6 Case/)
  const selected = await r.press(screen, /Только мой список/)
  assert.equal((await r.db.get()).scope, 'watch')
  await r.press(selected, /Весь каталог/)
  assert.equal((await r.db.get()).scope, 'all')
  const before = await r.go('settings')
  await r.go('/del ' + name(3))
  assert.ok(!(await r.db.get()).watch.includes(name(3)))
  assert.match((await r.press(before, /Кейсы/)).text, /устарела/)
  assert.equal((await r.db.get()).type, 'all')
})
test('Старая карточка по той же цене в изменённом списке и вернувшийся товар с другой ценой', async () => {
  const r = await ready(2)
  const link = data(await r.go('found'), /Series 0/)
  r.parts[0][0][1] = 29000
  await r.go('scan')
  await r.flush()
  assert.match((await r.go(link)).text, /изменился/)
  assert.equal((await r.results()).found.find((l) => l.id === '1000').price, 29000)
})
