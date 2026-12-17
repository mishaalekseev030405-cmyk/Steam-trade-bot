import { summarizeHistory } from './estimate.js'
import {
  pages,
  learn,
  remember,
  collect,
  restore,
  chooseNames,
  attachRival,
  groupKey
} from './candidates.js'
import { defaults, evaluate, order } from './rules.js'
import {
  read,
  manifest,
  orders,
  catalog,
  inspectIndex,
  select,
  detail,
  match,
  sales,
  save,
  views,
  validTime,
  bytes,
  check
} from './market.js'

const clone = (x) => JSON.parse(JSON.stringify(x))
export const PARTS = 12
export const BATCH = 20
const LEASE = 90000
const HISTORY_TTL = 10800000
export const initial = () => ({
  version: 0,
  config: 0,
  on: true,
  next: 0,
  f: { ...defaults },
  type: 'all',
  scope: 'all',
  watch: [],
  lots: [],
  job: null,
  last: null,
  lastOK: 0,
  attempt: 0,
  wait: 0,
  status: 'Ещё не проверено',
  checked: 0,
  rounds: 0,
  missed: 0,
  coverage: null,
  rotation: null,
  elapsed: 0,
  request: null,
  draft: '',
  lastTick: 0,
  historyCursor: '',
  search: null,
  named: null,
  sort: 'diff',
  hidden: [],
  started: 0
})
export function storage(kv, owner) {
  const key = 'cs2:v2:' + owner
  const get = () => kv.get(key, { consistent: true })
  async function swap(a, b) {
    // Выдача ограничена, прогресс и курсор очереди вытеснять нельзя.
    const overhead = bytes({ ...b, lots: [] })
    let used = overhead
    b.lots = b.lots.filter((l) => {
      const n = bytes(l) + 1
      if (used + n > 59000) return false
      used += n
      return true
    })
    check(used < 60000, 'Состояние слишком велико')
    return (await kv.compareAndSwap(key, a, b)).ok
  }
  async function change(f) {
    for (let i = 0; i < 5; i++) {
      const a = await get()
      if (!a) return null
      const b = clone(a)
      if (!f(b)) return a
      b.version++
      if (await swap(a, b)) return b
    }
    throw Error('Повторите команду')
  }
  return {
    get,
    change,
    swap,
    init: () => kv.add(key, initial()),
    once: (id) => kv.add(key + '/event/' + id, 1, { ttl: 172800 }),
    page: async (id, data, ttl = 600) => {
      const path = key + '/page/' + id
      if (data === undefined) return kv.get(path, { consistent: true })
      check(bytes(data) < 60000, 'Превышен размер очереди')
      return kv.set(path, data, { ttl })
    },
    readPages: async (ids) => {
      const keys = ids.map((id) => key + '/page/' + id)
      if (typeof kv.getMany === 'function') return kv.getMany(keys, { consistent: true })
      return Promise.all(keys.map((path) => kv.get(path, { consistent: true })))
    },
    history: async (id, data) => {
      const path = key + '/sales/' + id
      if (data === undefined) return kv.get(path)
      return kv.set(path, data, { ttl: 3600 })
    }
  }
}
export function stop(s) {
  s.job = null
  s.request = null
  s.on = false
  s.status = 'На паузе'
  s.draft = ''
}
function issue(e) {
  const msg = String(e?.message || '')
  if (e?.retry) return 'Ограничение частоты • HTTP ' + e.http
  return /^(HTTP \d{3}|Тайм-аут|Заявки устарели|Повреждён JSON|Неверный формат|Адрес ответа отклонён|Превышен размер|Нет соединения)/.test(
    msg
  )
    ? msg
    : 'Источник недоступен'
}
function add(r, reason, n = 1) {
  r.reasons[reason] = (r.reasons[reason] || 0) + n
}
function newJob(s, t, mode, target) {
  const id = s.version + 1
  s.job = {
    id,
    stage: 'offer',
    step: 0,
    busy: false,
    mode,
    target: target || null,
    until: t + LEASE,
    due: t,
    tries: 0,
    row: {
      time: 0,
      at: 0,
      part: 0,
      total: 0,
      count: 0,
      filtered: 0,
      matched: 0,
      exact: 0,
      active: 0,
      invalid: 0,
      stats: 0,
      uniqueNames: 0,
      requests: 0,
      catalogReads: 0,
      indexReads: 0,
      cacheHits: 0,
      summaries: 0,
      evaluated: 0,
      historyHits: 0,
      historyReasons: {},
      statsErrors: 0,
      quotes: 0,
      parts: 0,
      bad: 0,
      reasons: {},
      errors: [],
      started: t,
      attempts: 0,
      orderNote: '',
      candidates: 0
    }
  }
  if (target) s.lots = s.lots.filter((l) => l.id !== target.id)
  s.status = target ? 'Перепроверяется № ' + target.id : 'Проверка в очереди'
}
function choose(s, j, m, at, now) {
  const files = m.items.map((x) => x.slice(0, -5))
  const total = files.length,
    signature = [...files].sort().join(',')
  let c = s.coverage
  if (j.target) {
    const same = files.indexOf(j.target.file)
    return { part: same >= 0 ? same : j.target.part % total, files }
  }
  const same = c?.at === at && c.signature === signature
  if (!same || c.seen.length === total) {
    c = s.coverage = {
      at,
      signature,
      total,
      seen: [],
      failed: [],
      since: now,
      stamp: same && c.stamp ? c.stamp : j.id + '-' + j.step,
      below: same && c.below ? c.below : null
    }
  }
  if (!s.checked && !s.next && total > PARTS * 2) s.next = total - PARTS
  let part = s.next % total
  const done = new Set([...c.seen, ...c.failed])
  if (done.size >= total) {
    c.failed = []
    done.clear()
    for (const id of c.seen) done.add(id)
  }
  while (done.has(files[part])) part = (part + 1) % total
  return { part, files }
}
function advance(s, j, part, files, ok, now) {
  if (j.target) return
  const c = s.coverage
  if (!ok) {
    s.missed++
    c.failed.push(files[part])
  } else {
    c.seen.push(files[part])
    if (c.seen.length === files.length) {
      s.rounds++
      s.lastFull = now - c.since
    }
    if (!s.rotation) s.rotation = { start: j.row.started, total: files.length, n: 0 }
    if (++s.rotation.n >= s.rotation.total) {
      s.elapsed = now - s.rotation.start
      s.rotation = null
    }
  }
  s.next = (part + 1) % files.length
}
function note(r, msg) {
  if (!r.errors.includes(msg) && r.errors.length < 6) r.errors.push(msg)
}
function summary(s, j, now) {
  const r = j.row
  if (j.target && j.verdict) return j.verdict
  if (j.target && r.parts) return 'ID и цена подтверждены • № ' + j.target.id
  if (!r.parts) return 'Источник недоступен'
  const v = views(s, now),
    n = v.found.length
  if (v.history.length) return 'По истории • ' + v.history.length
  if (n) return 'Свежих находок • ' + n
  if (!r.exact) return r.orderNote || 'Нет доступа к точным заявкам'
  if (r.statsErrors) return 'Частичная проверка • нет статистики'
  return 'Совпадений нет в проверенных частях'
}
// Очередь содержит только прошедших предварительную проверку кандидатов.
// Страницы максимум по 20 имён, дробятся также по байтам.
async function stageHistory(db, j, lots, after) {
  const groups = new Map()
  for (const l of lots) {
    if (!groups.has(l.name)) groups.set(l.name, [])
    groups.get(l.name).push(l)
  }
  const prefix = [j.id, j.step].join('-')
  let page = [],
    size = 2,
    number = 0
  async function flush() {
    if (!page.length) return
    await db.page(prefix + '-' + number++, page)
    page = []
    size = 2
  }
  for (const [name, list] of groups) {
    let group
    for (const l of list) {
      const sizeOfLot = bytes(l) + 1
      if (size + sizeOfLot + bytes(name) + 20 > 50000 || (!group && page.length === BATCH)) {
        await flush()
        group = null
      }
      if (!group) {
        group = { name, lots: [] }
        page.push(group)
        size += bytes(group) + 1
      }
      group.lots.push(l)
      size += sizeOfLot
    }
  }
  await flush()
  j.work = { prefix, number, index: 0, offset: 0, after }
  j.stage = 'catalog'
}
function retryable(e, j) {
  return (e?.temporary || e?.retry) && j.tries < 2
}
export function engine({ db, enqueue, fetcher, now, partsPerRun = PARTS }) {
  async function queue(job, delay = 1) {
    const input = { ticket: job.id, stage: job.stage, step: job.step }
    try {
      await enqueue('scan', input, { delay })
      return true
    } catch {
      await db.change((s) => {
        if (s.job?.id !== job.id || s.job.step !== job.step || s.job.busy) return false
        s.job.until = 0
        s.status = 'Очередь недоступна • повторите проверку'
        return true
      })
      return false
    }
  }
  async function start(mode = 'auto', target = '', price = '', tick = 0, config = null) {
    const a = await db.get(),
      t = now()
    if (!a || (config != null && a.config !== config) || a.wait > t) return false
    if (
      mode === 'auto' &&
      (!a.on ||
        (tick
          ? tick <= a.lastTick || tick < a.started || tick > t + 1000
          : a.lastAuto && t - a.lastAuto < 60000))
    )
      return false
    const old = target
      ? a.lots.find((x) => x.id === target && (!price || String(x.price) === String(price)))
      : null
    if (target && (!old || !validTime(old.at, t))) return false
    const b = clone(a)
    if (a.job?.until > t) {
      if (!old || a.request || a.job.target) return false
      b.request = old
      b.version++
      return db.swap(a, b)
    }
    b.request = null
    if (mode === 'auto') {
      b.lastAuto = t
      if (tick) b.lastTick = tick
    }
    if (!b.started) b.started = t
    if (a.job && !a.job.row.historyReasons) b.job = null
    if (b.job && !target && t - a.job.row.started < 300000 && a.job.recoveries !== 1) {
      // Истёкшая аренда после ошибки очереди или прерванной задачи.
      b.job.step++
      b.job.busy = false
      b.job.until = t + LEASE
      b.job.due = t
      b.job.recoveries = 1
      b.status = 'Продолжение прерванной проверки'
    } else newJob(b, t, mode, old)
    b.version++
    if (!(await db.swap(a, b))) return false
    return queue(b.job)
  }
  async function run(input = {}, tick = 0) {
    if (!input.ticket) return start('auto', '', '', tick)
    const first = await db.get(),
      t = now(),
      job = first?.job
    if (
      !job ||
      job.id !== input.ticket ||
      job.step !== input.step ||
      job.stage !== input.stage ||
      job.busy ||
      job.until <= t ||
      first.wait > t ||
      (job.mode === 'auto' && !first.on)
    )
      return false
    if (!job.row.historyReasons) {
      // Билеты 2.0 не содержат очереди кандидатов. Фильтры и режим владельца сохраняются.
      await db.change((s) => {
        if (s.job?.id !== job.id || s.job.step !== job.step) return false
        s.job = null
        s.request = null
        s.status = s.on ? 'Обновлено • ожидается проверка' : 'Пауза'
        return true
      })
      return false
    }
    const lock = clone(first)
    lock.job.busy = true
    lock.job.until = t + LEASE
    lock.version++
    if (!(await db.swap(first, lock))) return false
    const b = clone(lock),
      j = b.job,
      r = j.row
    let requests = 0,
      observed = null
    const get = async (path) => {
      check(++requests <= 3, 'Лимит запросов')
      r.requests = (r.requests || 0) + 1
      if (path === catalog) r.catalogReads = (r.catalogReads || 0) + 1
      if (path === manifest) r.indexReads = (r.indexReads || 0) + 1
      b.attempt = now()
      return read(fetcher, path, now)
    }
    const commit = async (delay = 0) => {
      const tm = now()
      if (tm >= lock.job.until) return false
      if (r.parts) b.last = clone(r)
      if (delay) {
        j.busy = false
        j.step++
        j.due = tm + delay * 1000
        j.until = j.due + LEASE
        b.status = j.tries ? 'Ожидание повтора' : 'Проверка продолжается'
      } else {
        b.job = null
        if (!b.status || b.status === lock.status) b.status = summary(b, j, tm)
      }
      if (!r.parts && r.errors.length) b.failed = r.errors.join(' • ')
      if (r.parts) b.failed = ''
      save(b, [], tm, j.target?.id)
      // Команда владельца могла прийти во время сети. Запись разрешена
      // только тому же билету с тем же шагом и действующей арендой.
      let current = lock
      for (let attempt = 0; attempt < 4; attempt++) {
        if (
          current?.job?.id !== j.id ||
          current.job.step !== lock.job.step ||
          !current.job.busy ||
          now() >= current.job.until
        )
          return false
        const update = clone(b)
        for (const key of ['watch', 'draft', 'request', 'config', 'on', 'started', 'lastTick'])
          update[key] = current[key]
        update.sort = current.sort || 'diff'
        update.search = current.search || null
        update.hidden = current.hidden || []
        if (observed && update.hidden.length) {
          const prices = new Map(observed.filter((l) => !l.conflict).map((l) => [l.id, l.price]))
          update.hidden = update.hidden.filter(
            ([id, price]) => !prices.has(id) || prices.get(id) >= price
          )
        }
        update.version = current.version
        let wait = delay
        if (!wait && update.request) {
          const requested = update.request
          update.request = null
          if (update.wait <= tm) {
            newJob(update, tm, 'manual', requested)
            wait = 1
          } else {
            update.lots = update.lots.filter((l) => l.id !== requested.id)
            update.status = 'Лот не подтверждён • ограничение источника'
          }
        }
        update.version++
        if (await db.swap(current, update)) return wait ? queue(update.job, wait) : true
        current = await db.get()
      }
      return false
    }
    const end = async () => {
      await remember(db, b, j, now())
      b.status = summary(b, j, now())
      return commit()
    }
    async function tail() {
      const complete = b.coverage && b.coverage.seen.length === b.coverage.total
      if (
        !j.target &&
        !complete &&
        r.attempts < Math.min(partsPerRun, r.total) &&
        now() - r.started < 220000
      ) {
        j.stage = 'offer'
        return commit(2)
      }
      if (j.pool && !j.verdict) {
        const picks = await restore(db, j.pool)
        if (!picks) {
          note(r, 'Очередь статистики устарела')
          return end()
        }
        if (j.nameOnly && r.parts > 1 && !j.hintsChecked && picks.some((l) => !l.hint)) {
          j.stage = 'hints'
          return commit(2)
        }
        const { selected, cursor } = chooseNames(picks, b.watch, b.historyCursor || '')
        if (!j.target) j.nextCursor = cursor
        for (const l of selected) {
          const stored = b.lots.find((x) => x.id === l.id && x.price === l.price)
          if (stored?.hint)
            Object.assign(l, { hint: stored.hint, hintAt: stored.hintAt, hintVolume: stored.hintVolume })
        }
        if (selected.length) {
          await stageHistory(db, j, selected, 'end')
          return commit(2)
        }
      }
      return end()
    }
    const afterHistory = async () => {
      if (j.nextCursor && j.work.after === 'end' && r.stats > 0) b.historyCursor = j.nextCursor
      const after = j.work.after
      delete j.work
      return after === 'tail' ? tail() : end()
    }
    try {
      if (j.stage === 'offer') {
        let m =
          j.index && validTime(j.index.read, now(), 15000) && j.index.left > 0
            ? await db.page(j.index.key)
            : null
        if (m && validTime(m.time * 1000, now(), 270000)) j.index.left--
        else {
          m = await get(manifest)
          const stamp = inspectIndex(m)
          if (!j.target && m.items.length > PARTS * 2 && validTime(stamp, now(), 270000)) {
            const key = j.id + '-' + j.step + '-index'
            j.index = { key, read: now(), left: 3 }
            await db.page(key, {
              time: m.time,
              items: m.items,
              format: m.format,
              success: true,
              currency: 'RUB'
            })
          }
        }
        const at = inspectIndex(m)
        if (!validTime(at, now())) {
          b.status = 'Данные устарели • снимок предложений или время неверно'
          note(r, b.status)
          return commit()
        }
        const { part, files } = choose(b, j, m, at, now())
        r.total = files.length
        r.part = part
        const file = files[part]
        let rows
        try {
          rows = await get('full-export/' + file)
          check(Array.isArray(rows))
        } catch (e) {
          delete j.index
          if (e.retry || retryable(e, j)) throw e
          advance(b, j, part, files, false, now())
          r.attempts++
          j.tries = 0
          note(r, 'Часть ' + (part + 1) + ' • ' + issue(e))
          if (j.target) j.verdict = 'Не подтверждён • файл недоступен'
          return await tail()
        }
        const { lots, below, ids, reasons, bad } = select(rows, m, part, b, now())
        if (!validTime(at, now())) {
          b.status = 'Данные устарели во время чтения'
          return commit()
        }
        observed = [...lots, ...below]
        const isCurrent = b.coverage?.at === at && b.coverage.signature === [...files].sort().join(',')
        const snapshot = isCurrent ? b.coverage.stamp || String(at) : j.id + '-' + j.step
        for (const l of observed) {
          l.file = file
          l.snapshot = snapshot
        }
        const list = j.target
          ? lots.filter(
              (l) =>
                l.id === j.target.id &&
                l.price === j.target.price &&
                l.name === j.target.name &&
                l.key === j.target.key
            )
          : lots
        if (j.target && !list.length) {
          const price = ids.get(j.target.id)
          j.verdict =
            price != null && Number(price) !== j.target.price
              ? 'Цена изменилась • прошлый лот снят с показа'
              : 'Лот не подтверждён в проверенной части'
        }
        let book = null
        if (list.length && (!j.nameOnly || j.target)) {
          try {
            const data = await get(orders)
            r.quotes = timestampSafe(data.time)
            book = match(list, data, now())
            if (!book.exact && book.byName) j.nameOnly = true
          } catch (e) {
            if (retryable(e, j) && !e.retry) throw e
            if (e.retry) b.wait = now() + e.retry * 1000
            note(r, 'Заявки • ' + issue(e))
            r.orderNote = 'Нет доступа к заявкам'
          }
        }
        if (book) {
          r.active = book.active
          r.invalid = book.invalid
          r.exact = book.exact
          r.orderNote = book.exact
            ? 'Заявки проверены'
            : book.byName
              ? 'Заявки только по имени • нет точной привязки'
              : 'Нет доступа к точным заявкам'
        }
        r.time = now()
        r.at = at
        r.parts++
        r.attempts++
        r.count += rows.length
        r.filtered += list.length
        r.bad += bad
        for (const [reason, n] of Object.entries(reasons)) add(r, reason, n)
        b.lastOK = r.time
        b.checked += rows.length
        j.tries = 0
        advance(b, j, part, files, true, now())
        if (!j.target) {
          const seen = new Map(
            b.lots.filter((l) => l.at === at && l.file !== file).map((l) => [l.id, l])
          )
          for (const l of list) {
            const previous = seen.get(l.id)
            if (
              previous &&
              (previous.price !== l.price ||
                previous.name !== l.name ||
                previous.key !== l.key ||
                previous.conflict)
            )
              l.conflict = true
          }
        }
        b.lots = b.lots.filter((l) =>
          j.target
            ? l.id !== j.target.id
            : !ids.has(l.id) && l.file !== file && (l.part !== part || files.includes(l.file))
        )
        const ranked = []
        for (const l of list) {
          if (l.conflict) {
            add(r, 'Конфликт ID')
            continue
          }
          if (!l.bid) {
            add(r, 'Нет точной заявки')
            continue
          }
          r.matched++
          const p = evaluate(l, b.f, now(), true)
          if (p.ok) {
            l.strict = true
            ranked.push({ lot: l, profit: p.profit, id: l.id, sales: 0 })
          } else add(r, p.reason)
        }
        if (j.target && list.length) {
          const l = list[0]
          const competitors = [...lots, ...below].filter(
            (x) => x.id !== l.id && groupKey(x) === groupKey(l)
          )
          if (j.target.rival && j.target.rival.file !== file) competitors.push(j.target.rival)
          attachRival(l, competitors)
        }
        if (!j.verdict) await collect(db, b, j, list, ids, now(), below)
        if (!j.target && j.names) b.named = { ...j.names, at }
        save(b, list, now(), j.target?.id)
        if (b.wait > now()) return end()
        if (ranked.length) {
          r.candidates += ranked.length
          await stageHistory(
            db,
            j,
            ranked.sort(order).map((x) => x.lot),
            'tail'
          )
          return commit(2)
        }
        return await tail()
      }
      if (j.stage === 'hints') {
        // Вторая сверка только для короткого списка, без повторного чтения книги на каждом файле.
        try {
          const data = await get(orders)
          const pool = (await restore(db, j.pool)) || []
          const display = [...pool, ...b.lots.filter((l) => !l.bid)]
          const book = match(display, data, now())
          if (pool.length) j.pool = await pages(db, j.id + '-' + j.step + '-updated', pool)
          r.quotes = book.bidAt
          r.active = book.active
          r.invalid = book.invalid
        } catch (e) {
          if (e.retry || retryable(e, j)) throw e
          note(r, 'Заявки • ' + issue(e))
        }
        j.hintsChecked = true
        j.tries = 0
        return await tail()
      }
      if (j.stage === 'catalog' || j.stage === 'history') {
        const w = j.work,
          key = w.prefix + '-' + w.index
        const groups = await db.page(key)
        if (!groups?.length) {
          note(r, 'Очередь статистики устарела')
          return await afterHistory()
        }
        if (j.stage === 'catalog') {
          const idx = (await get(catalog))?.history
          check(idx && typeof idx === 'object' && !Array.isArray(idx))
          // Одна загрузка справочника для нескольких страниц, без сохранения всего справочника.
          const until = Math.min(w.number, w.index + 6)
          for (let index = w.index; index < until; index++) {
            const idKey = w.prefix + '-' + index
            const page = index === w.index ? groups : await db.page(idKey)
            if (!page) break
            for (const group of page) {
              const id = idx[group.name]
              group.code =
                Object.hasOwn(idx, group.name) && /^[1-9]\d{0,14}$/.test(String(id)) ? String(id) : ''
            }
            await db.page(idKey, page)
            w.ready = index + 1
          }
          j.stage = 'history'
          j.tries = 0
          return commit(1)
        }
        while (w.offset < groups.length && requests < 3 && now() - t < 18000) {
          const g = groups[w.offset]
          if (!g.lots.some((l) => validTime(l.at, now()))) {
            add(r, 'Лот устарел в очереди', g.lots.length)
            w.offset++
            continue
          }
          try {
            check(g.code, 'Нет ID истории')
            let info = await db.history(g.code)
            if (
              !info ||
              info.version !== 2 ||
              info.currency !== 'RUB' ||
              info.code !== g.code ||
              info.name !== g.name ||
              !validTime(info.statsAt, now(), HISTORY_TTL) ||
              !validTime(info.saved, now(), 3600000)
            ) {
              const data = await get('v2/full-history/' + g.code)
              const stat = sales(data, g.code)
              check(validTime(stat.statsAt, now(), HISTORY_TTL), 'Статистика устарела')
              check(
                (data.currency ?? 'RUB') === 'RUB' &&
                  (data.data.currency ?? 'RUB') === 'RUB' &&
                  String(data.appid ?? 730) === '730' &&
                  String(data.data.appid ?? 730) === '730' &&
                  (data.data.market_hash_name ?? g.name) === g.name
              )
              const series = Array.isArray(data.data.format)
                ? summarizeHistory(data, g.code, g.name, now())
                : null
              info = {
                ...stat,
                series,
                version: 2,
                currency: 'RUB',
                name: g.name,
                code: g.code,
                saved: now()
              }
              await db.history(g.code, info)
            } else r.cacheHits++
            if (info.series) r.summaries++
            learn(j, info, g.lots[0])
            const enhanced = g.lots.map((l) => ({
              ...l,
              statsAt: info.statsAt,
              sales: info.sales,
              series: info.series
            }))
            for (const l of enhanced) {
              if (l.strict) {
                const value = evaluate(l, b.f, now())
                if (!value.ok) add(r, value.reason)
              } else {
                const q = detail(l, b, now())
                if (q?.kind === 'history') r.historyHits++
                else {
                  const why =
                    q?.scenario?.reason || (l.conflict ? 'Конфликт ID' : 'Нет пригодной истории')
                  r.historyReasons[why] = (r.historyReasons[why] || 0) + 1
                }
                r.evaluated++
              }
            }
            save(b, enhanced, now(), j.target?.id)
            r.stats++
          } catch (e) {
            if (e.retry || retryable(e, j)) throw e
            r.statsErrors++
            note(r, 'История • ' + (e.message === 'Статистика устарела' ? e.message : issue(e)))
            if (g.lots[0].bid) add(r, 'Нет статистики', g.lots.length)
          }
          j.tries = 0
          w.offset++
        }
        if (w.offset < groups.length) return commit(2)
        if (++w.index < w.number) {
          w.offset = 0
          j.stage = w.index < w.ready ? 'history' : 'catalog'
          return commit(2)
        }
        return await afterHistory()
      }
      throw Error('Этап не найден')
    } catch (e) {
      const type =
        j.stage === 'catalog'
          ? 'Каталог'
          : j.stage === 'history'
            ? 'История'
            : requests === 3 || j.stage === 'hints'
              ? 'Заявки'
              : 'Выгрузка'
      note(r, type + ' • ' + issue(e))
      if (e.retry) b.wait = now() + e.retry * 1000
      if (retryable(e, j)) {
        j.tries++
        const delay = e.retry || j.tries * 3
        if (delay <= 60) return commit(delay)
      }
      if (j.stage === 'catalog' && !e.retry) {
        r.statsErrors++
        return afterHistory()
      }
      b.status =
        (j.target ? 'Не подтверждён • ' : '') +
        (r.parts ? 'Частичная проверка' : 'Источник недоступен') +
        ' • ' +
        issue(e)
      return commit()
    }
  }
  return { start, run }
}
function timestampSafe(n) {
  return Number.isSafeInteger(n) && n > 0 && n < 8640000000000 ? n * 1000 : 0
}
