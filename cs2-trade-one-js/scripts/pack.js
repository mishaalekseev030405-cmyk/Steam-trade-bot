import { readFileSync, readdirSync, lstatSync, writeFileSync } from 'node:fs'
import { zipSync, unzipSync } from 'fflate'
import { createHash } from 'node:crypto'
import { include, rootFiles, folders } from './policy.js'
const files = {}
const prefix = 'cs2-trade-one-js/'
function add(name) {
  if (!include(name) || !lstatSync(name).isFile()) throw Error('Недопустимый файл ' + name)
  files[prefix + name] = readFileSync(name)
}
for (const name of rootFiles) add(name)
for (const dir of folders)
  for (const path of readdirSync(dir, { recursive: true })) {
    const name = dir + '/' + path.replaceAll('\\', '/')
    if (include(name)) add(name)
  }
const output = 'CS2_Trade_One_JS_v1.0.zip'
const archive = zipSync(files, { level: 7, mtime: new Date(2026, 0, 1) })
const verify = unzipSync(archive)
for (const [name, bytes] of Object.entries(files)) {
  if (!bytes.equals(verify[name])) throw Error('Ошибка сверки ' + name)
}
writeFileSync(output, archive)
console.log(
  output,
  Object.keys(files).length,
  'файлов • SHA-256',
  createHash('sha256').update(archive).digest('hex')
)
