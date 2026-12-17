import { spawnSync } from 'node:child_process'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ask, enterID, prepare, root, privateDir } from '../owner.js'

const emptyError =
  'Не подтверждено пустое приложение без кода и расписаний. Загрузка отменена. Используйте нового бота.'
const synced = (tasks) => !/another environment|NOT RUNNING HERE|OUT OF SYNC/i.test(tasks)
export function preflight(snapshot, status, tasks) {
  // ora печатает эту строку в stderr при запуске CLI через pipe.
  tasks = tasks.replace(/^- Checking tasks\.\.\.\r?$/gm, '')
  const app = status.match(/^Linked to (app\d+) \(saved\)\s*$/m)?.[1]
  const revision = snapshot.match(/Snapshot updated — 0 modules \(revision (\d+)\)/)?.[1]
  if (
    !app ||
    (status.match(/^Linked to /gm) || []).length !== 1 ||
    (status.match(/^Local revision:/gm) || []).length !== 1 ||
    (snapshot.match(/Snapshot updated/g) || []).length !== 1 ||
    /Warning:|Error:/i.test(tasks + ' ' + snapshot) ||
    !revision ||
    status.match(/^Local revision: (\d+)/m)?.[1] !== revision ||
    /Modified:|Deleted locally|Warning:|static|^[ \t]*[~-] /im.test(status) ||
    !synced(status) ||
    (status.match(/^[ \t]*\+ /gm) || []).length !== 1 ||
    !/^\s*\+ market-scan\s+\*\/5 \* \* \* \*\s+scan\s*$/m.test(status) ||
    !/^\s*Queue\s+pending 0\s+running 0\s+Schedules\s+\(none\)\s*Tasks run in the environment this CLI is connected to\.\s*$/.test(
      tasks
    ) ||
    !synced(tasks)
  )
    throw Error(emptyError)
  return app
}
export function verified(tasks) {
  const match = tasks.match(
    /^[ \t]*market-scan\s+\*\/5 \* \* \* \*\s+scan\s+next: ((?:(?:tomorrow|\d{4}-\d\d-\d\d) )?\d\d:\d\d UTC)\b/m
  )
  if (
    !match ||
    !synced(tasks) ||
    /Warning:|Error:/i.test(tasks) ||
    !tasks.includes('Tasks run in the environment this CLI is connected to.')
  )
    throw Error('Код мог загрузиться, но активное расписание не подтверждено. Выполните npm run status.')
  return match[1]
}
export async function deploy(run, confirm) {
  run('login')
  const check = () => {
    const snapshot = run('fetch'),
      status = run('status')
    const app = preflight(snapshot, status, run('tasks'))
    return { app, revision: status.match(/^Local revision: (\d+)/m)[1] }
  }
  const { app, revision } = check()
  if ((await confirm(app)) !== app) throw Error('Подключение отменено до загрузки.')
  const latest = check()
  if (latest.app !== app || latest.revision !== revision)
    throw Error('Приложение или его ревизия изменились. Загрузка отменена.')
  run('push')
  return verified(run('tasks'))
}
function run(cmd) {
  const cli = join(root, 'node_modules', '@tgcloud', 'cli', 'bin', 'tgcloud.js')
  const interactive = cmd === 'login'
  const res = spawnSync(process.execPath, [cli, cmd], {
    cwd: privateDir,
    encoding: 'utf8',
    stdio: interactive ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' }
  })
  if (res.status !== 0)
    throw Error(
      'Команда tgcloud ' +
        cmd +
        ' не завершена. Проверьте подключение и доступ Serverless. При ошибке push сначала выполните npm run status.'
    )
  return interactive ? '' : res.stdout + '\n' + res.stderr
}
async function main() {
  if (Object.keys(process.env).some((k) => /^(TGCLOUD_|TG_CLOUD_)/i.test(k) && process.env[k]))
    throw Error('Для запуска нужен терминал без переменных TGCLOUD_* и TG_CLOUD_*.')
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw Error('Откройте команду в интерактивном терминале.')
  if (process.argv.includes('--status')) {
    const status = run('status')
    if (!/Webhook: in sync/.test(status))
      console.warn('Привязка обработчиков не подтверждена. Проверьте Serverless в BotFather.')
    console.log('Следующий запуск по данным Telegram — ' + verified(run('tasks')))
    return
  }
  const id = await enterID()
  const repeat = await ask('Повторите числовой ID владельца для проверки > ')
  if (id !== repeat) throw Error('ID не совпадают. Запустите подключение ещё раз.')
  prepare(id)
  console.log(
    'Откроется защищённый ввод официального CLI. Используйте CLI Access нового бота в BotFather.'
  )
  const next = await deploy(run, (app) =>
    ask('Сверьте с BotFather. Для загрузки в пустое приложение ' + app + ' введите ' + app + ' > ')
  )
  console.log(
    'Расписание активно. Следующее выполнение — ' + next + '. Откройте чат и отправьте /start.'
  )
  const status = run('status')
  if (!/Webhook: in sync/.test(status))
    console.warn('Привязка обработчиков не подтверждена. Проверьте Serverless в BotFather.')
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
}
