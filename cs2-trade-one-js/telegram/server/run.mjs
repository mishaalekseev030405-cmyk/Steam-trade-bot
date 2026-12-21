import { journal } from './journal.mjs'
import { market, pacer, credentials, delay } from './exchange.mjs'
import { trader } from './trade.mjs'
import { mobile } from './mobile.mjs'
import { DatabaseSync } from 'node:sqlite'
import { timingSafeEqual } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { storage, engine } from '../tgcloud/lib/run.js'
import { action, allowed, validOwner } from '../tgcloud/lib/chat.js'
import { MAX_BYTES } from '../tgcloud/lib/market.js'

const WINDOW = 300_000
export function openKV(path, now = Date.now) {
  const sql = new DatabaseSync(path)
  sql.exec(
    'PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, expires INTEGER NOT NULL DEFAULT 0); CREATE INDEX IF NOT EXISTS expiry ON kv(expires)'
  )
  const query = sql.prepare('SELECT v FROM kv WHERE k=? AND (expires=0 OR expires>?)')
  const insert = sql.prepare(
    'INSERT INTO kv(k,v,expires) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v,expires=excluded.expires'
  )
  const add = sql.prepare(
    'INSERT INTO kv(k,v,expires) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v,expires=excluded.expires WHERE kv.expires>0 AND kv.expires<=?'
  )
  const swap = sql.prepare('UPDATE kv SET v=?,expires=0 WHERE k=? AND v=? AND (expires=0 OR expires>?)')
  const expire = sql.prepare('DELETE FROM kv WHERE expires>0 AND expires<=?')
  const encode = (v) => {
    const s = JSON.stringify(v)
    if (typeof s !== 'string' || Buffer.byteLength(s) >= 64000) throw Error('Размер KV')
    return s
  }
  const ttl = (o) => (o?.ttl ? now() + o.ttl * 1000 : 0)
  return {
    sql,
    get(k) {
      const row = query.get(k, now())
      return row ? JSON.parse(row.v) : null
    },
    getMany(keys) {
      return keys.map((k) => this.get(k))
    },
    set(k, v, o) {
      insert.run(k, encode(v), ttl(o))
      return true
    },
    add(k, v, o) {
      return add.run(k, encode(v), ttl(o), now()).changes === 1
    },
    compareAndSwap(k, a, b) {
      return { ok: swap.run(encode(b), k, encode(a), now()).changes === 1 }
    },
    prune() {
      expire.run(now())
    },
    close() {
      sql.close()
    }
  }
}

async function boundedJSON(response, max) {
  if (+response.headers.get('content-length') > max) {
    await response.body?.cancel()
    throw Error('Размер ответа')
  }
  const reader = response.body.getReader()
  const buffers = []
  let count = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      count += value.length
      if (count > max) {
        await reader.cancel()
        throw Error('Размер ответа')
      }
      buffers.push(value)
    }
    return JSON.parse(Buffer.concat(buffers).toString('utf8'))
  } finally {
    reader.releaseLock()
  }
}
export async function marketFetch(url, options) {
  const r = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(19000) })
  if (!r.ok) await r.body?.cancel()
  return {
    ok: r.ok,
    status: r.status,
    url: r.url,
    redirected: r.redirected,
    headers: r.headers,
    json: () => boundedJSON(r, MAX_BYTES)
  }
}
export function botAPI(token) {
  if (!/^\d{5,16}:[A-Za-z0-9_-]{20,100}$/.test(token || '')) throw Error('Неверный формат BOT_TOKEN')
  return async (method, body = {}) => {
    let r, data
    try {
      r = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(method === 'getUpdates' ? 36000 : 12000)
      })
      data = await boundedJSON(r, 4_000_000)
    } catch {
      throw Error('Telegram: ошибка соединения')
    }
    if (!r.ok || !data.ok) {
      const retry = Number(data.parameters?.retry_after)
      throw Object.assign(Error('Telegram HTTP ' + r.status), {
        status: r.status,
        notModified: /message is not modified/i.test(data.description || ''),
        retry: Number.isFinite(retry) && retry > 0 ? Math.min(300, retry) : 0
      })
    }
    return data.result
  }
}
function ownPrivate(message) {
  const id = String(message?.from?.id || '')
  return (
    validOwner(id) &&
    allowed(id, message.from, message.chat) &&
    !message.forward_origin &&
    !message.forward_date &&
    !message.is_automatic_forward
  )
}
function equalCode(a, b) {
  if (!b || typeof a !== 'string' || a.length !== b.length) return false
  const x = Buffer.from(a),
    y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}
export function createApp({
  kv,
  api,
  setupCode,
  now = Date.now,
  fetcher = marketFetch,
  exchange = market({ key: '' }),
  canRun = () => true
}) {
  let owner = String(kv.get('vps:owner') || '')
  let ctx,
    observedTick = -1,
    trade,
    ui,
    observedBatch = 0
  const assessed = new Map()
  const connect = () => {
    const db = storage(kv, owner)
    // The engine persists due time, stage and ticket. The loop resumes that exact ticket.
    const state = () => kv.get('cs2:v2:' + owner)
    const j = journal(kv.sql, owner, now)
    trade = trader({ j, api: exchange, now, state, canRun })
    ui = mobile({ api: exchange, j, worker: trade, now, state })
    function onAssess({ lot, batch }) {
      if (observedBatch !== batch) {
        observedBatch = batch
        assessed.clear()
      }
      if (lot.series && assessed.size < 10000) assessed.set(lot.id, lot)
    }
    ctx = { db, now, worker: engine({ db, now, fetcher, onAssess, enqueue: async () => {} }) }
  }
  if (validOwner(owner)) connect()
  async function dispatch(input, source) {
    const special = await ui.handle(input, source)
    if (special) return special
    return ui.decorate(await action(ctx, input, source))
  }
  async function handle(u) {
    const m = u?.message,
      q = u?.callback_query
    let pairing = false
    if (!ctx && ownPrivate(m) && typeof m.text === 'string') {
      const match = /^\/start(?:@[a-zA-Z0-9_]+)?\s+([a-f0-9]{32})$/.exec(m.text.trim())
      if (match && equalCode(match[1], setupCode)) {
        const id = String(m.from.id)
        kv.add('vps:owner', id)
        owner = String(kv.get('vps:owner'))
        if (owner === id) {
          connect()
          pairing = true
        }
      }
    }
    if (!ctx || !Number.isSafeInteger(u?.update_id)) return
    if (ownPrivate(m) && String(m.from.id) === owner && typeof m.text === 'string') {
      if (!(await ctx.db.once('u' + u.update_id))) return
      const result = await dispatch(pairing ? '/start' : m.text, 'message')
      if (result) await api('sendMessage', { chat_id: m.chat.id, ...result })
    } else if (
      q &&
      !q.message?.forward_origin &&
      !q.message?.forward_date &&
      !q.message?.is_automatic_forward &&
      allowed(owner, q.from, q.message?.chat) &&
      typeof q.data === 'string' &&
      typeof q.id === 'string'
    ) {
      if (!(await ctx.db.once('u' + u.update_id))) return
      try {
        await api('answerCallbackQuery', { callback_query_id: q.id })
      } catch {}
      const result = await dispatch(q.data, 'button')
      try {
        await api('editMessageText', {
          chat_id: q.message.chat.id,
          message_id: q.message.message_id,
          ...result
        })
      } catch (e) {
        if (!e.notModified) throw e
      }
    }
  }
  async function step() {
    if (!ctx) return false
    const state = await ctx.db.get(),
      t = now()
    if (!state) return false
    const job = state.job
    if (
      job &&
      !job.busy &&
      job.until > t &&
      job.due <= t &&
      (!state.wait || state.wait <= t) &&
      (job.mode !== 'auto' || state.on)
    ) {
      return ctx.worker.run({ ticket: job.id, stage: job.stage, step: job.step })
    }
    const tick = Math.floor(t / WINDOW) * WINDOW
    if (tick !== observedTick) {
      observedTick = tick
      if (!job || job.until <= t) return ctx.worker.run({}, tick)
    }
    return false
  }
  async function tradeTick() {
    if (!ctx || !exchange.ready) return
    const s = await ctx.db.get()
    const candidates = observedBatch === s?.last?.started ? [...assessed.values()] : s?.lots || []
    await trade.cycle(candidates)
  }
  return { handle, step, tradeTick, owner: () => owner, state: () => ctx?.db.get() }
}

async function main() {
  const setupCode = process.env.SETUP_CODE
  if (!/^[a-f0-9]{32}$/.test(setupCode || '')) throw Error('SETUP_CODE не настроен')
  const api = botAPI(process.env.BOT_TOKEN)
  const kv = openKV(process.env.DB_FILE || '/var/lib/torgash/bot.sqlite')
  let stopped = false,
    channelReadyUntil = 0
  const pace = pacer()
  const exchange = market({ key: credentials(), steamKey: credentials('steam'), pace })
  const fetcher = async (url, options) => {
    await pace()
    const r = await marketFetch(url, options)
    if (r.status === 429 || r.headers.get('retry-after')) pace.hold(delay(r.headers.get('retry-after')))
    return r
  }
  const app = createApp({
    kv,
    api,
    setupCode,
    exchange,
    fetcher,
    canRun: () => !stopped && Date.now() < channelReadyUntil
  })
  const bot = await api('getMe')
  const webhook = await api('getWebhookInfo')
  if (webhook.url) throw Error('Есть активный webhook. Отключите прежнюю установку перед запуском.')
  console.log('Telegram подключён: @' + bot.username)
  console.log(
    app.owner() ? 'Владелец привязан' : 'Ожидается личная привязка. Код находится в терминале установки.'
  )
  kv.set('vps:ready', {
    pid: process.pid,
    version: 3,
    at: Date.now(),
    key: exchange.ready,
    steam: exchange.steamReady
  })
  for (const signal of ['SIGTERM', 'SIGINT'])
    process.once(signal, () => {
      stopped = true
    })
  const polling = async () => {
    let offset = Number(kv.get('vps:offset') || 0)
    while (!stopped) {
      try {
        const updates = await api('getUpdates', {
          offset,
          timeout: 25,
          limit: 40,
          allowed_updates: ['message', 'callback_query']
        })
        if (updates.length) channelReadyUntil = 0
        for (const update of updates) {
          if (stopped) break
          if (!Number.isSafeInteger(update.update_id)) continue
          try {
            await app.handle(update)
          } catch {
            console.warn('Не удалось обработать сообщение. Повторите действие.')
          }
          offset = Math.max(offset, update.update_id + 1)
          kv.set('vps:offset', offset)
        }
        if (updates.length < 40) channelReadyUntil = Date.now() + 42000
      } catch (e) {
        channelReadyUntil = 0
        if (e.status === 409) console.warn('Обнаружен другой запущенный экземпляр бота.')
        else console.warn('Соединение с Telegram временно недоступно.')
        await sleep(Math.max(3, e.retry || (e.status === 409 ? 60 : 5)) * 1000)
      }
    }
  }
  const scan = async () => {
    let nextPrune = 0
    while (!stopped) {
      try {
        if (Date.now() >= nextPrune) {
          kv.prune()
          nextPrune = Date.now() + 600000
        }
        await app.step()
      } catch {
        console.warn('Ошибка фонового шага. Действует восстановление очереди.')
      }
      await sleep(500)
    }
  }
  const tradeLoop = async () => {
    while (!stopped) {
      try {
        await app.tradeTick()
      } catch {
        console.warn('Сверка торговли не завершена. Проверьте раздел «Мои сделки».')
      }
      for (let i = 0; i < 30 && !stopped; i++) await sleep(1000)
    }
  }
  await Promise.all([polling(), scan(), tradeLoop()])
  kv.close()
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((e) => {
    console.error(
      'Запуск остановлен. ' +
        (String(e.message).startsWith('Есть активный webhook')
          ? e.message
          : 'Проверьте токен, интернет и настройки.')
    )
    process.exitCode = 1
  })
