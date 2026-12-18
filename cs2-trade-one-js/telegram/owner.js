import {
  existsSync,
  chmodSync,
  mkdirSync,
  readFileSync,
  lstatSync,
  writeFileSync,
  readdirSync
} from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline/promises'
import { validOwner } from './tgcloud/lib/chat.js'

export const root = dirname(fileURLToPath(import.meta.url))
export const privateDir = join(root, '.private')
export const modules = [
  'handlers/message.js',
  'handlers/callback_query.js',
  'tasks/scan.js',
  'lib/chat.js',
  'lib/market.js',
  'lib/rules.js',
  'lib/estimate.js',
  'lib/candidates.js',
  'lib/quota.js',
  'lib/run.js',
  'lib/owner.js',
  'lib/platform.js'
]
export const cloudFiles = ['tgcloud.jsonc', ...modules.map((p) => 'tgcloud/' + p)]
export async function ask(prompt) {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw Error('Откройте команду в интерактивном терминале.')
  const io = createInterface({ input: process.stdin, output: process.stdout })
  try {
    return (await io.question(prompt)).trim()
  } finally {
    io.close()
  }
}
export async function enterID() {
  const n = await ask('Введите числовой Telegram ID вашего личного аккаунта (без @) > ')
  if (!validOwner(n)) throw Error('Нужен положительный числовой ID личного аккаунта.')
  return n
}
function directory(path) {
  if (!existsSync(path)) mkdirSync(path, { mode: 0o700 })
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Требуется обычная папка без ссылок.')
  chmodSync(path, 0o700)
}
export function prepare(id, target = privateDir) {
  if (!validOwner(id)) throw Error('Неверный ID владельца. Введите положительное целое число.')
  directory(target)
  for (const dir of ['.tgcloud', 'tgcloud', 'tgcloud/lib', 'tgcloud/handlers', 'tgcloud/tasks'])
    directory(join(target, dir))
  for (const p of readdirSync(join(target, 'tgcloud'), { recursive: true })) {
    const rel = p.replaceAll('\\', '/')
    if (!modules.includes(rel) && !['lib', 'handlers', 'tasks'].includes(rel))
      throw Error('Обнаружен посторонний файл в .private/tgcloud. Распакуйте выпуск заново.')
  }
  for (const file of cloudFiles) {
    const dest = join(target, file)
    if (existsSync(dest)) {
      const stat = lstatSync(dest)
      if (!stat.isFile() || stat.nlink !== 1) throw Error('Недопустимый файл в частной копии.')
    }
    const data =
      file === 'tgcloud/lib/owner.js'
        ? 'export const owner = ' + JSON.stringify(id) + '\n'
        : readFileSync(join(root, file))
    writeFileSync(dest, data, { mode: 0o600 })
    chmodSync(dest, 0o600)
  }
  return target
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    prepare(process.argv[2] || (await enterID()))
    console.log('Подготовлена закрытая папка .private. Публичные файлы остались без ID.')
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  }
}
