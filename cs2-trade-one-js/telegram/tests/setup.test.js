import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  existsSync,
  writeFileSync,
  mkdirSync,
  symlinkSync
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { prepare } from '../owner.js'
import { preflight, verified, deploy } from '../scripts/connect.js'
const snapshot = 'Snapshot updated — 0 modules (revision 17)'
const status =
  'Linked to app123 (saved)\nLocal revision: 17\nWebhook: in sync\nNew (not yet deployed):\n  tgcloud/tasks/scan.js\nSchedules (tgcloud.jsonc)\n  + market-scan   */5 * * * *   scan'
const tasks =
  'Queue\n  pending 0   running 0\nSchedules\n  (none)\nTasks run in the environment this CLI is connected to.'
const after = tasks.replace('(none)', 'market-scan  */5 * * * *   scan   next: 11:15 UTC')
test('Публичная конфигурация закрыта. Настройка создаёт только частную копию и сохраняет локальную привязку', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cs2-private-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const target = join(root, '.private')
  for (const invalid of ['', '-1', 'abc', '@user', '01', '9007199254740992'])
    assert.throws(() => prepare(invalid, target))
  assert.equal(existsSync(target), false)
  prepare('7', target)
  const read = (f) => readFileSync(f, 'utf8')
  assert.match(read(join(target, 'tgcloud/lib/owner.js')), /['"]7['"]/)
  assert.match(read('tgcloud/lib/owner.js'), /['"]['"]/)
  assert.equal(read(join(target, 'tgcloud.jsonc')), read('tgcloud.jsonc'))
  const retained = join(target, '.tgcloud', 'keep')
  writeFileSync(retained, 'test')
  prepare('8', target)
  assert.equal(read(retained), 'test')
  assert.match(read(join(target, 'tgcloud/lib/owner.js')), /['"]8['"]/)
  const linked = join(root, 'external')
  mkdirSync(linked)
  symlinkSync(linked, join(root, 'link'), 'junction')
  assert.throws(() => prepare('7', join(root, 'link')))
})
test('Перед push проверены номер приложения, ревизия, отсутствие чужого кода, расписаний и задач', () => {
  assert.equal(preflight(snapshot, status, tasks), 'app123')
  for (const args of [
    [snapshot.replace('0 modules', '1 module'), status, tasks],
    [snapshot, status.replace('17', '22'), tasks],
    [snapshot, status + '\nDeleted locally', tasks],
    [snapshot, status + '\n  - reminder   * * * * *   send', tasks],
    [snapshot, status.replace('saved', 'from env'), tasks],
    [snapshot, status, after],
    [snapshot, status, tasks.replace('running 0', 'running 1')],
    [snapshot, status, ''],
    [snapshot, status + '\nWebhook: OUT OF SYNC', tasks]
  ]) {
    assert.throws(() => preflight(...args))
  }
  assert.ok(verified(after))
  assert.throws(() => verified(tasks))
  assert.throws(() => verified(after.replace('next: 11:15 UTC', 'paused')))
})
test('Подключение с имитатором CLI. Отмена или смена приложения блокирует push. Есть контроль следующего запуска', async () => {
  for (const mode of ['ok', 'cancel', 'other', 'occupied', 'lost']) {
    let pushes = 0,
      checks = 0
    const run = (cmd) => {
      if (cmd === 'fetch')
        return mode === 'occupied' ? snapshot.replace('0 modules', '2 modules') : snapshot
      if (cmd === 'status')
        return mode === 'other' && ++checks > 1 ? status.replace('123', '222') : status
      if (cmd === 'tasks') return pushes && mode !== 'lost' ? after : tasks
      if (cmd === 'push') pushes++
      else assert.equal(cmd, 'login')
    }
    const action = () => deploy(run, async () => (mode === 'cancel' ? '' : 'app123'))
    if (mode === 'ok') assert.match(await action(), /11:15 UTC/)
    else await assert.rejects(action)
    assert.equal(pushes, ['ok', 'lost'].includes(mode) ? 1 : 0)
  }
})
test('Противоречивая привязка, дополнительное расписание и предупреждение CLI останавливают публикацию', () => {
  for (const [a, b] of [
    [status + '\nLinked to app999 (saved)', tasks],
    [status, tasks + '\n  old-job  */1 * * * *    send'],
    [status, tasks + '\nWarning: unknown status'],
    [status.replace('market-scan', 'other'), tasks],
    [status.replace('Local revision: 17', 'Local revision: 171'), tasks]
  ])
    assert.throws(() => preflight(snapshot, a, b))
})
test('Официальный CLI с перенаправленным выводом печатает индикатор проверки в stderr', () => {
  assert.equal(
    preflight(snapshot + '\n- Fetching snapshot...\n', status, tasks + '\n- Checking tasks...\n'),
    'app123'
  )
})
test('Смена ревизии в момент подтверждения и неопределённое расписание блокируют загрузку', async () => {
  let calls = 0
  const run = (cmd) => {
    if (cmd === 'fetch') return ++calls === 1 ? snapshot : snapshot.replace('17', '18')
    if (cmd === 'status') return calls === 1 ? status : status.replace('17', '18')
    if (cmd === 'tasks') return tasks
    if (cmd === 'push') calls++
  }
  await assert.rejects(() => deploy(run, async (app) => app))
  assert.equal(calls, 2)
  assert.throws(() => preflight(snapshot, status, tasks.split('Tasks run')[0]))
  assert.throws(() => preflight(snapshot, status + '\n  + unintended  */2 * * * *  scan', tasks))
  assert.throws(() => verified(after.replace('market-scan', 'other-market-scan')))
  assert.throws(() => verified(after + '\nWarning: unknown status'))
})
