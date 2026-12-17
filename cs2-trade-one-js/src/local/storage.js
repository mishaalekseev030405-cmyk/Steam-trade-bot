import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, writeFileSync, readFileSync, renameSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { initial } from '../application/app.js'
import { start, wallet } from '../core/rules.js'

const hash = (s) => createHash('sha256').update(s).digest('hex')
function validate(d) {
  if (
    d.schema !== 1 ||
    !['demo', 'market'].includes(d.source) ||
    !Number.isSafeInteger(d.rev) ||
    !d.stack.length
  )
    throw Error('Неверная схема')
  for (const b of [d.demo, d.market]) {
    const balance = b.history.reduce((n, x) => (x.type === 'sell' ? n + x.profit : n), start)
    if (
      !Number.isSafeInteger(b.cash) ||
      b.cash < 0 ||
      b.cash + wallet(b).invested !== balance ||
      b.purchased.length !== new Set(b.purchased).size ||
      wallet(b).free < 0 ||
      b.positions.some((p) => !b.purchased.includes(p.id))
    )
      throw Error('Нарушена целостность баланса')
  }
}
export function database(dir, file = 'trade.sqlite', seed) {
  if (!/^(trade|restored-[a-f0-9-]+)\.sqlite$/.test(file)) throw Error('Неизвестная база')
  if (!seed && file !== 'trade.sqlite' && !existsSync(join(dir, file))) throw Error('Копия не найдена')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(dir, file))
  const copy = join(dir, 'backup.json')
  try {
    // EXCLUSIVE удерживается до закрытия соединения, ОС освободит блокировку при аварии.
    db.exec(
      'PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL); COMMIT'
    )
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok')
      throw Error('Ошибка проверки SQLite')
    const select = db.prepare('SELECT body FROM state WHERE id=1')
    const save = db.prepare('INSERT OR REPLACE INTO state(id,body) VALUES(1,?)')
    if (!select.get()) save.run(JSON.stringify(seed ?? initial()))
    const get = () => JSON.parse(select.get().body)
    function change(fn) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const d = get(),
          out = fn(d)
        if (out?.then) throw Error('В транзакции запрещено ожидание')
        validate(d)
        save.run(JSON.stringify(d))
        db.exec('COMMIT')
        return out
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    }
    const saved = get()
    validate(saved)
    if (!seed && saved[saved.source].pending)
      change((d) => {
        d[d.source].pending = null
        d.stack = [{ name: 'home' }]
        d.rev++
      })
    function backup() {
      const body = select.get().body
      writeFileSync(copy + '.tmp', JSON.stringify({ body, sha256: hash(body) }), {
        mode: 0o600,
        flush: true
      })
      renameSync(copy + '.tmp', copy)
      return 'Копия сохранена • data/backup.json'
    }
    function restore() {
      const { body, sha256 } = JSON.parse(readFileSync(copy, 'utf8'))
      if (hash(body) !== sha256) throw Error('Повреждённая копия')
      const data = JSON.parse(body)
      validate(data)
      const name = 'restored-' + randomUUID() + '.sqlite'
      const restored = database(dir, name, data)
      try {
        if (hash(JSON.stringify(restored.get())) !== sha256) throw Error('Состояния различаются')
      } finally {
        restored.close()
      }
      return 'Копия проверена • data/' + name
    }
    return { get, change, backup, restore, label: 'SQLite • локально', close: () => db.close() }
  } catch (e) {
    db.close()
    throw e
  }
}
