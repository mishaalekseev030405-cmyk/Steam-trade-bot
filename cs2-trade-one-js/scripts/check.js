import { readFileSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { strict as assert } from 'node:assert'
import { validateCode, folders } from './policy.js'
const pkg = JSON.parse(readFileSync('package.json'))
const lock = JSON.parse(readFileSync('package-lock.json'))
assert.equal(process.versions.node.split('.')[0], '24', 'Используйте Node.js 24 LTS')
assert.deepEqual(Object.keys(pkg.dependencies ?? {}), [])
assert.deepEqual(Object.keys(pkg.devDependencies).sort(), ['esbuild', 'fflate', 'playwright'])
assert.deepEqual(lock.packages[''].devDependencies, pkg.devDependencies)
for (const [name, item] of Object.entries(lock.packages)) {
  if (!name) continue
  assert.match(name, /^node_modules\/(?:playwright(?:-core)?|fflate|esbuild|@esbuild\/[\w-]+|fsevents)$/)
  assert.ok(
    item.resolved.startsWith('https://registry.npmjs.org/') && item.integrity.startsWith('sha512-')
  )
}
let total = 0
for (const dir of folders) {
  for (const rel of readdirSync(dir, { recursive: true })) {
    if (!rel.endsWith('.js')) continue
    const name = dir + '/' + rel.replaceAll('\\', '/')
    const res = spawnSync(process.execPath, ['--check', name], { encoding: 'utf8' })
    assert.equal(res.status, 0, res.stderr)
    if (['src', 'fixtures', 'ui'].includes(dir)) validateCode(name, readFileSync(name, 'utf8'))
    total++
  }
}
console.log('Проверено модулей • ' + total + '. Синтаксис, зависимости и границы сети в порядке.')
