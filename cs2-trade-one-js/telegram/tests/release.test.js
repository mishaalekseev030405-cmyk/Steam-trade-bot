import assert from 'node:assert/strict'
import test from 'node:test'
import { approve, files } from '../scripts/pack.js'
import { cloudFiles } from '../owner.js'
import { readFileSync } from 'node:fs'
test('Разрешён только проверенный состав ZIP. Нет сайтов, локальной базы, учётных данных и ID', () => {
  for (const bad of [
    '.tgcloud/credentials',
    '.private/tgcloud/lib/owner.js',
    '.env',
    'demo.html',
    'ui/browser.js',
    'db.sqlite',
    'node_modules/sdk/index.js',
    '../project'
  ]) {
    assert.throws(() => approve(bad, ''))
  }
  assert.throws(() => approve('tgcloud/lib/owner.js', 'export const owner = "7"'))
  for (const value of [
    'app' + '123:' + 'x'.repeat(35),
    '123456' + ':' + 'x'.repeat(36),
    'ghp_' + 'a'.repeat(40)
  ]) {
    assert.throws(() => approve('results/tests.txt', value))
  }
  assert.ok(files.includes('tgcloud.jsonc'))
  for (const name of cloudFiles) approve(name, readFileSync(name, 'utf8'))
})
