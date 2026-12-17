import test from 'node:test'
import assert from 'node:assert/strict'
import { include, validateCode } from '../scripts/policy.js'
test('В ZIP попадают исходники и материалы без рабочих данных и секретов', () => {
  for (const name of [
    'src/core/rules.js',
    'ui/fonts/OFL.txt',
    'fixtures/market.js',
    'docs/screenshots/320-01-home.png',
    'package-lock.json',
    'PREVIEW.html'
  ])
    assert.equal(include(name), true, name)
  for (const name of [
    '.env',
    'docs/.env',
    'data/trade.sqlite',
    'node_modules/a.js',
    'src/credentials.json',
    'src/a.log',
    'data/backup.json',
    'src/.cache/secret.js',
    'docs/token.md',
    '../readme.md',
    'src/local/.env.js'
  ])
    assert.equal(include(name), false, name)
})
test('Проверка отклоняет Telegram, торговые маршруты и прямую сеть ядра', () => {
  for (const body of [
    "import 'telegraf'",
    'fetch(url)',
    "import fs from 'node:fs'",
    "import http from 'node:https'",
    "const p='/api/v2/buy?';",
    "const p='https://api.telegram.org'",
    'process.env.USER'
  ])
    assert.throws(() => validateCode('src/core/one.js', body))
  assert.doesNotThrow(() => validateCode('src/core/one.js', 'export const value = 3'))
})
