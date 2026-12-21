import { DatabaseSync, backup } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { journal } from './journal.mjs'
import { validOwner } from '../tgcloud/lib/chat.js'

function check(ok) {
  if (!ok) throw Error('check')
}
function connect(file, readOnly) {
  check(existsSync(file))
  const db = new DatabaseSync(file, { readOnly })
  db.exec('PRAGMA busy_timeout=5000;PRAGMA trusted_schema=OFF')
  return db
}
function get(db, key) {
  return JSON.parse(db.prepare('SELECT v FROM kv WHERE k=?').get(key)?.v ?? 'null')
}
function owner(db) {
  const o = String(get(db, 'vps:owner') || '')
  check(validOwner(o))
  const s = get(db, 'cs2:v2:' + o)
  check(s && s.f && Array.isArray(s.lots) && Array.isArray(s.watch))
  return o
}
function digest(db, table, order) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name=? AND type='table'").get(table))
    return createHash('sha256').digest('hex')
  const h = createHash('sha256')
  for (const row of db.prepare('SELECT * FROM ' + table + ' ORDER BY ' + order).iterate())
    h.update(JSON.stringify(row) + '\n')
  return h.digest('hex')
}
function integrity(db) {
  check(db.prepare('PRAGMA quick_check').get().quick_check === 'ok')
}
async function execute([cmd, file, other, flag, steam]) {
  const db = connect(file, cmd !== 'migrate')
  try {
    const o = owner(db)
    if (cmd === 'ready') {
      const r = get(db, 'vps:ready')
      check(
        r?.version === 3 &&
          r.pid === Number(other) &&
          r.key === (flag === '1') &&
          r.steam === (steam === '1')
      )
      const saved = JSON.parse(db.prepare('SELECT body FROM trade_control WHERE singleton=1').get().body)
      check(saved.mode === 'stop')
      return
    }
    integrity(db)
    if (cmd === 'backup') {
      check(!existsSync(other))
      await backup(db, other)
    }
    if (cmd === 'migrate') {
      const j = journal(db, o)
      j.stop()
      for (const p of j.all()) check(p.account === j.config().account && p.custom && p.lot.id)
      db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
    }
    if (!['backup', 'migrate', 'verify'].includes(cmd)) throw Error()
    const ref = connect(other, true)
    try {
      integrity(ref)
      check(owner(ref) === o)
      for (const [table, k] of [
        ['kv', 'k'],
        ['trade_positions', 'custom']
      ]) {
        if (cmd === 'verify') {
          // Уже запущенная служба могла уточнить статус ранее оформленной сделки.
          if (
            table === 'trade_positions' &&
            ref.prepare("SELECT 1 FROM sqlite_schema WHERE name='trade_positions'").get()
          ) {
            const find = db.prepare('SELECT version FROM trade_positions WHERE custom=? AND lot=?')
            for (const row of ref.prepare('SELECT custom,lot,version FROM trade_positions').iterate())
              check(find.get(row.custom, row.lot)?.version >= row.version)
          }
          continue
        }
        check(digest(db, table, k) === digest(ref, table, k))
      }
      if (ref.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='trade_events'").get()) {
        const n = ref.prepare('SELECT count(*) n FROM trade_events').get().n
        check(db.prepare('SELECT count(*) n FROM trade_events').get().n >= n)
      }
    } finally {
      ref.close()
    }
  } finally {
    db.close()
  }
}
execute(process.argv.slice(2)).catch(() => {
  console.error('Не пройдена проверка SQLite, владельца или состояния службы.')
  process.exitCode = 1
})
