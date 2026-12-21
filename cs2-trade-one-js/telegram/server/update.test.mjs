import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  cpSync,
  existsSync,
  statSync,
  symlinkSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { openKV } from './run.mjs'
import { initial } from '../tgcloud/lib/run.js'
import { journal } from './journal.mjs'
import { simulate } from './replay.mjs'
import { DAY } from './strategy.mjs'

test('Проигрывание не использует цены из будущего, непроданный предмет остаётся в капитале', () => {
  const name = 'Series 0 Case',
    end = 1800000000000
  const past = Array.from({ length: 35 }, (_, i) => [end - (35 - i) * 12000000, 45000])
  const duringLock = Array.from({ length: 35 }, (_, i) => [end + 3 * DAY + i * 9500000, 45000])
  const series = [
    { name, rows: [...past, [end, 30000], [end, 500000], ...duringLock, [end + 8 * DAY, 49000]] }
  ]
  const noFresh = simulate(
    [{ name, rows: [...past, [end, 30000], [end + 8 * DAY, 49000]] }],
    'STEAM',
    end + 18 * DAY
  )
  assert.equal(noFresh.unsold, 1)
  const r = simulate(series, 'STEAM', end),
    later = simulate(series, 'STEAM', end + 10 * DAY)
  assert.equal(r.entered, 1)
  assert.equal(r.unsold, 1)
  assert.equal(r.tiedKop, 30000)
  assert.equal(r.modelClosedKop, 0)
  assert.equal(r.ifOpenWorthZeroKop, -30000)
  assert.equal(later.unsettled, 1)
  assert.deepEqual(r.decisions, later.decisions)
  assert.ok(r.decisions.every((x) => x.lastKnown < x.time))
  const sold = simulate(series, 'STEAM', end + 18 * DAY)
  assert.equal(sold.settled, 1)
  assert.equal(sold.modelClosedKop, 8475)
})
test('Обновление на копии. Реальный процесс Node с имитацией systemctl и Telegram. Откат не теряет резерв', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vps-upgrade-')),
    root = dir + '/root',
    src = dir + '/src',
    data = dir + '/data',
    etc = dir + '/etc',
    app = root + '/app',
    db = data + '/bot.sqlite'
  const path = dir + '/bin',
    runtime = root + '/node24/bin'
  const stop = () => {
    try {
      const pid = Number(readFileSync(dir + '/pid'))
      if (pid > 1 && readFileSync('/proc/' + pid + '/cmdline', 'utf8').includes(app + '/server/run.mjs'))
        process.kill(pid, 'SIGTERM')
    } catch {}
  }
  t.after(() => {
    stop()
    rmSync(dir, { recursive: true, force: true })
  })
  for (const d of [path, root, data, etc, app + '/server', src, runtime, dir + '/cred'])
    mkdirSync(d, { recursive: true })
  symlinkSync(process.execPath, runtime + '/node')
  for (const d of ['tgcloud', 'tests', 'scripts', 'server', 'package.json'])
    cpSync(resolve(d), src + '/' + d, { recursive: true })
  if (process.env.OLD_TORGASH_SOURCE) {
    const old = process.env.OLD_TORGASH_SOURCE
    for (const d of ['tgcloud', 'server', 'package.json'])
      cpSync(join(old, d), app + '/' + d, { recursive: true })
  } else writeFileSync(app + '/server/run.mjs', 'if (process.argv[1]) setInterval(()=>{},1000)')
  const original = readFileSync(app + '/server/run.mjs', 'utf8')
  let kv = openKV(db)
  const s = initial()
  s.watch = ['Series 0 Case']
  s.hidden = [['600', 29000]]
  s.on = false
  s.checked = 199
  s.f.min = 5201
  kv.set('vps:owner', '7')
  kv.set('cs2:v2:7', s)
  kv.set('vps:offset', 150)
  kv.close()
  writeFileSync(etc + '/bot.env', 'DB_FILE=' + db + '\n')
  const script = readFileSync('server/update.sh', 'utf8')
    .replace('[[ $EUID -eq 0 ]]', 'true')
    .replace('export PATH=', 'export PATH=' + path + ':')
    .replaceAll('/opt/torgash', root)
    .replaceAll('/var/lib/torgash', data)
    .replaceAll('/etc/torgash', etc)
    .replaceAll('/etc/systemd/system', dir + '/units')
    .replace('chown torgash "$work"', ':')
    .replace('runuser -u torgash -- ', '')
    .replace(' < /dev/tty', ' < "$root"/fake-"$name"')
    .replaceAll('> /dev/tty', '> /dev/null')
    .replaceAll('>/dev/tty', '>/dev/null')
    .replace('sleep 1', 'sleep 0.1')
    .replace('sleep 2', 'sleep 0.15')
  writeFileSync(src + '/server/update.sh', script)
  writeFileSync(
    dir + '/offline.mjs',
    `
 import {Socket} from 'node:net'
 Socket.prototype.connect=()=>{throw Error('offline')}
 globalThis.fetch=async (url)=>{
  const method=url.split('/').pop()
  if(method==='getUpdates')await new Promise(r=>setTimeout(r,35))
  return Response.json({ok:true,result:method==='getMe'?{username:'example'}:method==='getWebhookInfo'?{url:''}:[]})
 }`
  )
  const launcher = `#!/bin/bash
 set -e
 f="$SB/pid"
 case "$1" in
 show) case "$4" in
 User) echo torgash;;
 WorkingDirectory) echo "$SB/root/app";;
 MainPID) cat "$f";;
 esac;;
 is-active) [[ -s "$f" ]] && { [[ $(cat "$f") == 0 ]] || kill -0 "$(cat "$f")"; };;
 stop) if [[ -s "$f" ]] && [[ $(cat "$f") != 0 ]];then kill "$(cat "$f")" 2>/dev/null || true;sleep 0.16;fi
 rm -f "$f";;
 daemon-reload) true;;
 start)
 if [[ -f "$SB/fail-start" ]];then rm "$SB/fail-start";exit 1;fi
 if [[ -f "$SB/etc/market.key" ]];then cp "$SB/etc/market.key" "$SB/cred/market";fi
 if [[ -f "$SB/etc/steam.key" ]];then cp "$SB/etc/steam.key" "$SB/cred/steam";else rm -f "$SB/cred/steam";fi
 export CREDENTIALS_DIRECTORY="$SB/cred" DB_FILE="$SB/data/bot.sqlite"
 export SETUP_CODE=$(printf 'a%.0s' {1..32}) BOT_TOKEN=123456:$(printf 'a%.0s' {1..34})
 "$SB/root/node24/bin/node" --import "$SB/offline.mjs" "$SB/root/app/server/run.mjs" > "$SB/child.log" 2>&1 < /dev/null &
 echo $! > "$f";;
 *) exit 20;;
 esac`
  writeFileSync(path + '/systemctl', launcher, { mode: 0o700 })
  writeFileSync(dir + '/pid', '0')
  const run = (mode, expect = true) => {
    const result = spawnSync(
      '/bin/bash',
      [mode === 'upgrade' ? src + '/server/update.sh' : app + '/server/update.sh', mode, '--prompt'],
      {
        env: {
          SB: dir,
          PATH: process.env.PATH,
          LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH,
          LANG: 'C.UTF-8'
        },
        cwd: dir,
        encoding: 'utf8',
        timeout: 45000
      }
    )
    const log = result.stdout + result.stderr
    assert.ok(!log.includes('Z'.repeat(32)) && !log.includes('B'.repeat(32)))
    assert.equal(result.status === 0, expect, log)
    return log
  }
  writeFileSync(root + '/fake-market', '\n')
  run('upgrade')
  const stamp = readFileSync(root + '/previous', 'utf8').trim()
  const safe = root + '/backups/' + stamp + '/bot.sqlite'
  assert.equal(statSync(safe).mode & 0o777, 0o600)
  assert.ok(existsSync(app + '/server/journal.mjs'))
  kv = openKV(safe)
  assert.deepEqual(kv.get('cs2:v2:7'), s)
  kv.close()
  kv = openKV(db)
  assert.equal(kv.get('vps:owner'), '7')
  assert.deepEqual(kv.get('cs2:v2:7'), s)
  assert.equal(kv.get('vps:offset'), 150)
  assert.equal(kv.get('vps:ready').key, false)
  const j = journal(kv.sql, '7')
  assert.equal(j.config().mode, 'stop')
  kv.close()
  writeFileSync(root + '/fake-market', 'Z'.repeat(32) + '\n')
  run('key')
  writeFileSync(root + '/fake-steam', 'wrong\n')
  run('steam-key', false)
  writeFileSync(root + '/fake-steam', 'B'.repeat(32) + '\n')
  run('steam-key')
  assert.equal(statSync(etc + '/steam.key').mode & 0o777, 0o600)
  kv = openKV(db)
  assert.equal(kv.get('vps:ready').key, true)
  assert.equal(kv.get('vps:ready').steam, true)
  assert.equal(statSync(etc + '/market.key').mode & 0o777, 0o600)
  const fresh = journal(kv.sql, '7')
  const c = fresh.settings({
    budget: 50000,
    perName: 40000,
    perBuy: 40000,
    daily: 10000,
    count: 1,
    fee: 1000,
    route: 'STEAM'
  })
  const live = fresh.activate('76561198000000000', c.revision)
  fresh.reserve({
    c: live,
    custom: 'trade-after-upgrade',
    lot: { id: '543', price: 30000, name: 'Series 0 Case', source: 'STEAM' },
    quote: { pass: true, cost: 30000 },
    cash: 50000,
    prior: []
  })
  kv.close()
  run('rollback')
  assert.equal(readFileSync(app + '/server/run.mjs', 'utf8'), original)
  kv = openKV(db)
  assert.equal(journal(kv.sql, '7').find('trade-after-upgrade').reserve, 30000)
  assert.deepEqual(kv.get('cs2:v2:7'), s)
  kv.close()
  writeFileSync(dir + '/fail-start', '1')
  rmSync(etc + '/market.key', { force: true })
  rmSync(etc + '/steam.key', { force: true })
  assert.match(run('upgrade', false), /Возвращаю предыдущее приложение/)
  assert.equal(readFileSync(app + '/server/run.mjs', 'utf8'), original)
  kv = openKV(db)
  assert.equal(journal(kv.sql, '7').find('trade-after-upgrade').reserve, 30000)
  kv.close()
  assert.equal(existsSync(etc + '/market.key'), false)
  assert.equal(existsSync(etc + '/steam.key'), false)
  run('upgrade')
  kv = openKV(db)
  assert.equal(kv.get('vps:ready').key, true)
  assert.equal(kv.get('vps:ready').steam, true)
  assert.equal(journal(kv.sql, '7').config().mode, 'stop')
  assert.equal(journal(kv.sql, '7').find('trade-after-upgrade').reserve, 30000)
  kv.close()
})
