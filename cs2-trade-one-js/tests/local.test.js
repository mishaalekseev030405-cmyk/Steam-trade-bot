import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { database } from '../src/local/storage.js'
import { serve } from '../src/local/http.js'
import { rig } from './helpers.js'

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'trade-one-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
test('Два сканера одной базы запрещены, транзакция откатывается', (t) => {
  const dir = temp(t),
    store = database(dir)
  assert.throws(() => database(dir))
  assert.throws(() =>
    store.change((s) => {
      s.demo.cash = 1
      throw Error('interrupt')
    })
  )
  assert.equal(store.get().demo.cash, 300000)
  store.close()
})
test('Перезапуск сохраняет деньги, курсор, расписание, события и уведомления', async (t) => {
  const dir = temp(t),
    store = database(dir),
    r = rig({ store })
  await r.prepare()
  const e = r.event('confirm')
  await r.app.action(e)
  await r.go('home')
  await r.go('start')
  await r.go('scan')
  const before = store.get()
  store.close()
  const next = database(dir)
  const r2 = rig({ store: next })
  await r2.app.action(e)
  assert.equal(r2.b().cash, 270000)
  assert.equal(r2.b().cursor, 20)
  assert.deepEqual(next.get().job, before.job)
  await r2.go('home')
  await r2.go('scan')
  await r2.go('home')
  await r2.go('scan')
  for (const item of before.demo.feed)
    assert.equal(r2.b().feed.filter((x) => x.id === item.id).length, 1)
  next.close()
})
test('После аварийного выхода без commit остаётся исходная запись', async (t) => {
  const dir = temp(t),
    db = database(dir)
  await rig({ store: db }).buy()
  db.close()
  const proc = spawnSync(process.execPath, [
    '--input-type=module',
    '-e',
    "import {DatabaseSync} from 'node:sqlite';const db=new DatabaseSync(process.argv[1]);db.exec(\"BEGIN IMMEDIATE; UPDATE state SET body='{}'\");process.exit(53)",
    join(dir, 'trade.sqlite')
  ])
  assert.equal(proc.status, 53)
  const next = database(dir)
  assert.equal(next.get().demo.cash, 270000)
  next.close()
})
test('Копия восстанавливается отдельно, повреждённая копия отклоняется', async (t) => {
  const dir = temp(t),
    db = database(dir),
    r = rig({ store: db })
  await r.buy()
  db.backup()
  await r.go('home')
  await r.go('reset')
  await r.go('clear')
  db.restore()
  const restored = database(
    dir,
    readdirSync(dir).find((x) => x.startsWith('restored-') && x.endsWith('.sqlite'))
  )
  assert.equal(restored.get().demo.cash, 270000)
  assert.equal(db.get().demo.cash, 300000)
  restored.close()
  const file = join(dir, 'backup.json')
  writeFileSync(file, readFileSync(file, 'utf8').replace('270000', '1'))
  assert.throws(() => db.restore())
  db.close()
})
test('HTTP только IPv4 loopback, проверка источника и запрет подмены владельца', async (t) => {
  const srv = await serve({ dir: temp(t), port: 0 })
  t.after(() => srv.close())
  assert.match(srv.url, /^http:\/\/127\.0\.0\.1:\d+$/)
  const headers = { 'content-type': 'application/json', 'x-trade-local': '1', origin: srv.url }
  const saved = await fetch(srv.url + '/state').then((r) => r.json())
  const options = {
    method: 'POST',
    headers,
    body: JSON.stringify({ type: 'start', id: '1', args: { rev: saved.rev } })
  }
  for (const patch of [
    { origin: 'https://example.org' },
    { origin: '' },
    { 'x-trade-local': '' },
    { 'content-type': 'text/plain' }
  ]) {
    assert.equal(
      (await fetch(srv.url + '/action', { ...options, headers: { ...headers, ...patch } })).status,
      403
    )
  }
  assert.equal(
    (
      await fetch(srv.url + '/action', {
        ...options,
        body: options.body.replace('{', '{"user":"other",')
      })
    ).status,
    403
  )
  assert.equal((await fetch(srv.url + '/action', { ...options, body: '{' })).status, 400)
  const ok = await fetch(srv.url + '/action', options)
  assert.equal((await ok.json()).overview.running, true)
  assert.ok(ok.headers.get('content-security-policy').includes("frame-ancestors 'none'"))
  assert.equal((await fetch(srv.url + '/data/trade.sqlite')).status, 404)
})
test('Перезапуск между резервированием и списанием безопасно отменяет резерв', async (t) => {
  const dir = temp(t),
    store = database(dir)
  await rig({ store }).prepare()
  assert.equal(store.get().demo.pending.cost, 30000)
  store.close()
  const recovered = database(dir)
  assert.equal(recovered.get().demo.pending, null)
  assert.equal(recovered.get().demo.cash, 300000)
  recovered.close()
})
test('Блокировка сетевых вызовов автономных тестов', () => {
  assert.throws(() => fetch('https://invalid.invalid'), /отключена/)
})
test('Имя несуществующей восстановленной базы не создаёт пустой кошелёк', (t) => {
  const dir = temp(t)
  assert.throws(() => database(dir, 'restored-123.sqlite'))
  assert.throws(() => database(dir, '../trade.sqlite'))
  assert.deepEqual(readdirSync(dir), [])
})
