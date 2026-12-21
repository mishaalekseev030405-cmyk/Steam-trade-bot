import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { prepare, root, modules } from '../owner.js'
import { deploy, verified } from '../scripts/connect.js'
test('Официальный tgcloud на имитации API без сети. Синтетический владелец, расписание, повторная установка запрещена', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'torgash-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  prepare('7', dir)
  const calls = []
  const run = (cmd) => {
    calls.push(cmd)
    const cli = join(root, 'node_modules', '@tgcloud', 'cli', 'bin', 'tgcloud.js')
    const result = spawnSync(
      process.execPath,
      ['--import', new URL('./cli-service.js', import.meta.url).href, cli, cmd],
      {
        cwd: dir,
        timeout: 14000,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          HOME: dir,
          NO_COLOR: '1',
          FORCE_COLOR: '0',
          TGCLOUD_ASSUME_TTY: '1'
        },
        input: cmd === 'login' ? 'app' + '7:' + 'local' + '\n' : ''
      }
    )
    assert.equal(result.status, 0, 'Ошибка официального CLI на шаге ' + cmd)
    return result.stdout + '\n' + result.stderr
  }
  const next = await deploy(run, async (app) => {
    assert.equal(app, 'app7')
    return app
  })
  assert.match(next, /UTC/)
  assert.match(run('status'), /Webhook: in sync/)
  assert.match(verified(run('tasks')), /UTC/)
  const state = JSON.parse(readFileSync(join(dir, 'mock.json')))
  assert.equal(state.expected_revision, 17)
  assert.deepEqual(state.manifest.sort(), modules.map((m) => m.slice(0, -3)).sort())
  assert.equal(state.changed_sources['lib/owner'], 'export const owner = "7"\n')
  assert.equal(state.schedules['market-scan'].cron, '*/5 * * * *')
  assert.equal(state.schedules['market-scan'].task, 'scan')
  await assert.rejects(
    () => deploy(run, async () => assert.fail('Приложение уже занято')),
    /пустое приложение/
  )
  assert.equal(calls.filter((x) => x === 'push').length, 1)
})
