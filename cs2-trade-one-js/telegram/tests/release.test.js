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
test('В сборку входят все модули, тесты и обезличенные протоколы 2.2 без контрольной суммы внутри', async () => {
  const { readdirSync } = await import('node:fs')
  for (const dir of ['tgcloud', 'tests', 'scripts']) {
    for (const name of readdirSync(dir, { recursive: true }).filter((x) => x.endsWith('.js')))
      assert.ok(files.includes(dir + '/' + name.replaceAll('\\', '/')), name)
  }
  for (const name of [
    'tests.txt',
    'cli.txt',
    'market.json',
    'rotation.json',
    'comparison-2.1.json',
    'comparison-2.2.json'
  ])
    assert.ok(files.includes('results/' + name))
  assert.equal(
    files.some((f) => f.includes('SHA256') || f.endsWith('.zip')),
    false
  )
  const pkg = JSON.parse(readFileSync('package.json')),
    lock = JSON.parse(readFileSync('package-lock.json'))
  assert.equal(pkg.version, '2.2.0')
  assert.equal(pkg.version, lock.version)
  assert.equal(pkg.version, lock.packages[''].version)
  assert.deepEqual(pkg.devDependencies, lock.packages[''].devDependencies)
})
