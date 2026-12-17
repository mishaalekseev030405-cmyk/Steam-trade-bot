import { kv, fetch, tasks } from 'sdk'
import { owner } from './owner.js'
import { storage, engine } from './run.js'
export function connect() {
  const db = storage(kv, owner),
    now = () => Date.now()
  return {
    db,
    now,
    worker: engine({ db, now, fetcher: fetch, enqueue: (...args) => tasks.enqueue(...args) })
  }
}
export async function claim(db, ctx, type, id) {
  const n = ctx?.update?.update_id
  if (Number.isSafeInteger(n)) return db.once('u' + n)
  return id != null && /^[\w-]{1,60}$/.test(String(id)) && db.once(type + id)
}
