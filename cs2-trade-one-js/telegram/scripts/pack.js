import { readFileSync, writeFileSync, lstatSync } from 'node:fs'
import { zipSync, unzipSync } from 'fflate'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cloudFiles, root } from '../owner.js'
import assert from 'node:assert/strict'

export const files = [
  ...cloudFiles,
  '.gitignore',
  '.nvmrc',
  'package.json',
  'package-lock.json',
  'owner.js',
  'START_RU.txt',
  'PROGRESS_RU.md',
  'TEST_REPORT_RU.txt',
  ...['check', 'connect', 'pack', 'public', 'rotation', 'benchmark'].map((n) => 'scripts/' + n + '.js'),
  ...[
    'lab',
    'offline',
    'buttons.test',
    'handlers.test',
    'regression.test',
    'estimate.test',
    'history.test',
    'coverage.test',
    'reliability.test',
    'search.test',
    'setup.test',
    'release.test'
  ].map((n) => 'tests/' + n + '.js'),
  'results/tests.txt',
  'results/market.json',
  'results/cli.txt'
].sort()
export function approve(name, source) {
  if (!files.includes(name) || /(?:^|\/)\.(?:private|tgcloud|env)|\.html?$/i.test(name))
    throw Error('Файл вне состава выпуска')
  if (name === 'tgcloud/lib/owner.js' && !/^export const owner = (?:''|"")\s*$/.test(source))
    throw Error('Включён персональный ID')
  if (
    /(?:app\d+:[A-Za-z0-9_-]{10,}|\b\d{6,}:[A-Za-z0-9_-]{28,}|gh[pousr]_[A-Za-z0-9]{28,}|github_pat_[A-Za-z0-9_]{20,}|-----BEGIN [\w ]*PRIVATE KEY|https?:\/\/[^/\s]+:[^/\s]+@|["']?(?:token|password|api_key|secret)["']?\s*[:=]\s*['"][^'"]{5,}['"])/i.test(
      source
    )
  )
    throw Error('Найдены возможные секреты в ' + name)
}
export function archive() {
  const entries = Object.create(null)
  for (const path of files) {
    const full = join(root, path)
    assert.ok(lstatSync(full).isFile(), path)
    const buf = readFileSync(full)
    approve(path, buf.toString())
    entries[path] = buf
  }
  const zipped = zipSync(entries, { level: 9, mtime: new Date(2026, 0, 1, 0, 0, 0) })
  const contents = unzipSync(zipped)
  assert.deepEqual(Object.keys(contents).sort(), files)
  for (const k of files) assert.ok(entries[k].equals(contents[k]), k)
  return zipped
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const bytes = archive()
  writeFileSync(join(root, 'CS2_Telegram_Search.zip'), bytes)
  console.log(
    files.length +
      ' файлов, ' +
      bytes.length +
      ' байт. SHA-256 ' +
      createHash('sha256').update(bytes).digest('hex')
  )
}
