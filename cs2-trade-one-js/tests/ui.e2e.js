import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { serve } from '../src/local/http.js'
import { demo } from '../src/market/demo.js'
import { fields } from '../src/core/rules.js'
const shots = process.env.CAPTURE === '1'
if (shots) mkdirSync('docs/screenshots', { recursive: true })
const preview = pathToFileURL(resolve('PREVIEW.html')).href
async function scenario(t, width, offline = false, live) {
  const dir = mkdtempSync(join(tmpdir(), 'trade-e2e-'))
  const server = offline
    ? null
    : await serve({
        dir,
        port: 0,
        live: live ?? {
          ...demo,
          async read() {
            throw Error('Нет связи с Market.CSGO')
          }
        }
      })
  const browser = await chromium.launch()
  const ctx = await browser.newContext({
    viewport: { width, height: 844 },
    deviceScaleFactor: 1,
    offline,
    locale: 'ru-RU',
    serviceWorkers: 'block'
  })
  const page = await ctx.newPage(),
    errors = []
  t.after(async () => {
    await browser.close()
    await server?.close()
    rmSync(dir, { recursive: true, force: true })
    assert.deepEqual(errors, [])
  })
  page.on('pageerror', (e) => errors.push(e.message))
  await ctx.route('**/*', (route) => {
    const url = route.request().url()
    if (url === preview || (server && url.startsWith(server.url + '/'))) return route.continue()
    errors.push(url)
    return route.abort()
  })
  page.setDefaultTimeout(4500)
  await page.goto(offline ? preview : server.url)
  const root = page.locator('#panel')
  await root.locator('[data-action="scan"]').waitFor()
  async function check() {
    const result = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth])
    assert.ok(result[0] <= result[1], 'Прокрутка ' + result)
    assert.match(await root.innerText(), /ДЕМО • вымышленные цены|Market.CSGO • только чтение/)
    if ((await root.getAttribute('data-screen')) !== 'home') {
      await root.locator('[data-action="home"]').first().waitFor()
      await root.locator('[data-action="back"]').first().waitFor()
    }
  }
  async function click(action, value) {
    if (value != null) await page.locator('input').fill(value)
    const button = root.locator('[data-action="' + action + '"]:visible').first()
    const old = await root.getAttribute('data-rev')
    await button.click()
    await page.waitForFunction(
      (rev) => document.getElementById('panel').getAttribute('data-rev') !== rev,
      old
    )
    await check()
  }
  const route = async (...steps) => {
    for (const s of steps) await click(s)
  }
  const snap = async (label) => {
    if (shots)
      await page.screenshot({
        path: 'docs/screenshots/' + width + '-' + label + '.png',
        fullPage: true,
        animations: 'disabled'
      })
  }
  const has = async (re) => assert.match((await root.innerText()).replace(/\s/g, ' '), re)
  await check()
  return { page, root, click, route, has, snap }
}
for (const width of [320, 375, 430])
  test('Панель ' + width + ' • скан, покупка, продажа, отчёт', async (t) => {
    const { route, has, snap, page } = await scenario(t, width)
    await snap('01-home')
    await route('scan')
    await has(/Частичная проверка/)
    await snap('02-scan')
    await route('to:find', 'card:1001')
    await has(/\+60 ₽/)
    await snap('03-card')
    await route('refresh:1001', 'buy:1001')
    await has(/2 700 ₽/)
    await snap('04-confirm')
    await route('confirm')
    await page.reload()
    await page.locator('[data-action="position:1001"]').waitFor()
    await route('position:1001', 'sell:1001', 'confirm')
    await has(/3 060 ₽/)
    await snap('05-receipt')
    await route('to:stats')
    await has(/\+60 ₽/)
    await snap('06-stats')
    await route('period:1', 'period:7', 'period:30', 'period:0', 'home')
  })
test('PREVIEW работает без сервера в отключённой сети', async (t) => {
  const { route, has, snap } = await scenario(t, 1280, true)
  await snap('preview')
  await route('sample', 'buy:1001', 'confirm', 'position:1001', 'sell:1001', 'confirm', 'to:stats')
  await has(/3 060 ₽/)
})
test('Все разделы, отмена, сбои, фильтры, скрытие, выгрузка и копии', async (t) => {
  const { route, click, has, page, root } = await scenario(t, 320)
  await route('to:positions', 'home', 'to:history', 'home', 'to:stats')
  await has(/Пока нет данных/)
  await route('home', 'to:help', 'back', 'to:find', 'back', 'start', 'pause', 'fault')
  await has(/Учебный сбой/)
  await route(
    'home',
    'next',
    'sample',
    'watch:1001',
    'buy:1001',
    'cancel',
    'hide:1001',
    'to:find',
    'hidden',
    'show:1001',
    'back',
    'scan',
    'to:find'
  )
  await route(
    'sort:sales',
    'sort:price',
    'sort:profit',
    'filter:case',
    'filter:skin',
    'filter:all',
    'page:1'
  )
  const item = await root.locator('[data-action^="card:"]').first().getAttribute('data-action')
  await route(item, 'back')
  await has(/2 \/ 2/)
  await route('page:0', 'home', 'to:watch', 'page:1', 'page:0', 'add', 'cancel', 'search')
  await click('submit', 'xyz-none')
  await has(/Совпадений нет/)
  await route('back', 'search')
  await click('submit', 'Prisma 2')
  await route('pick:0', 'pick:0')
  await has(/Уже в списке/)
  await route('back', 'remove:0', 'add')
  await click('submit', 'UMP-45 | Crimson Foil (Field-Tested)')
  await route('home', 'to:wallet', 'edit:limit')
  await click('submit', '')
  await has(/Введите значение/)
  await click('submit', '-20')
  await has(/Введите число/)
  await click('submit', '2999,99')
  await route('home', 'to:settings', 'scope', 'scope', 'auto', 'cancel', 'auto', 'enable', 'disable')
  for (const [k, f] of Object.entries(fields)) {
    await click('edit:' + k)
    await click('submit', String(['₽', '×', '%'].includes(f[1]) ? f[4] / 100 : f[4]))
  }
  await route('source', 'scan')
  await has(/Нет связи/)
  await route(
    'home',
    'to:settings',
    'source',
    'sample',
    'buy:1001',
    'confirm',
    'position:1001',
    'manual:1001'
  )
  await click('submit', '250')
  await route('confirm')
  await has(/2 925 ₽/)
  await route('home', 'to:history')
  const download = page.waitForEvent('download')
  await click('csv')
  assert.equal((await download).suggestedFilename(), 'history-demo.csv')
  await route('home', 'to:diagnostics', 'backup')
  await has(/Копия сохранена/)
  await click('restore')
  await has(/Копия проверена/)
  await route('home', 'start', 'stop', 'reset', 'cancel', 'reset', 'clear')
  await has(/3 000 ₽/)
})
test('Кнопка «Остановить всё» доступна в ходе чтения', async (t) => {
  const started = Promise.withResolvers(),
    hold = Promise.withResolvers()
  const { route, root, page } = await scenario(t, 375, false, {
    ...demo,
    async read(...args) {
      started.resolve()
      await hold.promise
      return demo.read(...args)
    }
  })
  try {
    await route('to:settings', 'source', 'start')
    await root.locator('[data-action="scan"]').click()
    await started.promise
    await root.locator('[data-action="stop"]').click()
    await page.getByText('Поиск и автопокупка выключены').waitFor()
    await root.locator('[data-action="start"]').waitFor()
  } finally {
    hold.resolve()
  }
})
test('Быстрые кнопки, возврат из уведомления, внешнее название как текст', async (t) => {
  const unsafe = '<img src=x onerror=alert(1)>'
  const { page, root, route, click, has } = await scenario(t, 430, false, {
    ...demo,
    async catalog() {
      return [unsafe]
    }
  })
  await page.getByRole('button', { name: 'Меню', exact: true }).click()
  await page.getByRole('button', { name: 'К началу' }).click()
  await route('scan')
  await page.getByRole('button', { name: 'Уведомления', exact: true }).click()
  await route('open:1001', 'back', 'home', 'to:settings', 'source', 'to:watch', 'search')
  await click('submit', 'img')
  await has(/<img src=x/)
  assert.equal(await root.locator('img').count(), 0)
  await route('pick:0', 'back')
  await has(/<img src=x/)
})
