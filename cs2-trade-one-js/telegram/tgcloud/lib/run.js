import { summarizeHistory } from './estimate.js'
import {
  pages,
  cacheValid,
  consolidate,
  collect,
  restore,
  chooseNames,
  attachRival,
  groupKey
} from './candidates.js'
import { reserve, allowance } from './quota.js'
import { defaults, evaluate } from './rules.js'
import {
  read,
  manifest,
  orders,
  catalog,
  inspectIndex,
  snapshotKey,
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
    batched: typeof kv.getMany === 'function',
    histories: async (ids) => {
      const keys = ids.map((id) => key + '/sales/' + id)
      if (typeof kv.getMany === 'function') return kv.getMany(keys)
      return Promise.all(keys.map((path) => kv.get(path)))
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
    schema: 22,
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
      planned: 0,
      newNames: 0,
      assessed: 0,
      variants: 0,
      exactHits: 0,
      dataOps: 0,
      historyRequests: 0,
      invalidCache: 0,
      retries: 0,
      pageBytes: 0,
      conflicts: 0,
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
    signature = snapshotKey(m)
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
  if (r.incomplete) return 'Частичная проверка • ' + r.incomplete
  if (j.target && j.verdict) return j.verdict
  if (j.target && r.parts) {
    if (!s.lots.some((x) => x.id === j.target.id && validTime(x.at, now)))
      return 'Лот не подтверждён • цена устарела'
    if (!r.stats || r.statsErrors) return 'Расчёт не подтверждён • история недоступна или исчерпан лимит'
    return 'ID и цена подтверждены • № ' + j.target.id
  }
  if (!r.parts) return 'Источник недоступен'
  const v = views(s, now),
    n = v.found.length
  if (v.history.length) return 'По истории • ' + v.history.length
  if (n) return 'Свежих находок • ' + n
  if (!r.exact) return r.orderNote || 'Нет доступа к точным заявкам'
  if (r.statsErrors) return 'Частичная проверка • нет статистики'
  return 'Совпадений нет в проверенных частях'
}
// Обрабатываем все свежие сводки пакетами до отбора новых сетевых имён.
function assess(b, j, g, info, t, onAssess, batch) {
  const r = j.row
  const enhanced = []
  let priced = false
  for (const raw of g.lots) {
    const l = { ...raw, statsAt: info.statsAt, sales: info.sales, series: info.series }
    const q = detail(l, b, t)
    if (!q) {
      add(r, 'Лот устарел в очереди')
      continue
    }
    enhanced.push(l)
    r.variants++
    if (q.ok) {
      priced = true
      r.exactHits++
    } else {
      if (l.strict) {
        const value = evaluate(l, b.f, t)
        if (!value.ok) add(r, value.reason)
      }
      if (q.scenario?.gross) priced = true
      if (q.kind === 'history') r.historyHits++
      else {
        const why = q.scenario?.reason || (l.conflict ? 'Конфликт ID' : 'Нет пригодной истории')
        r.historyReasons[why] = (r.historyReasons[why] || 0) + 1
      }
      r.evaluated++
    }
    onAssess?.({
      lot: l,
      batch: r.started,
      name: l.name,
      id: l.id,
      code: g.code,
      key: l.key,
      diff: q.ok ? q.profit : (q.scenario?.diff ?? null),
      eligible: !!q.ok || q.kind === 'history'
    })
  }
  // Очень большая группа с точными заявками может занимать несколько страниц.
  if (enhanced.length && j.counted !== g.name) {
    j.counted = g.name
    r.stats++
    if (info.series) r.summaries++
  }
  if (priced && j.priced !== g.name) {
    j.priced = g.name
    r.assessed++
  }
  if (batch) {
    for (const item of enhanced) batch.push(item)
  } else if (enhanced.length) save(b, enhanced, t, j.target?.id)
}
async function stageHistory(db, j, groups) {
  const prefix = [j.id, j.step, 'work'].join('-')
  let page = [],
    size = 2,
    number = 0
  async function flush() {
    if (page.length) await db.page(prefix + '-' + number++, page)
    page = []
    size = 2
  }
  for (const { name, code, lane, lots } of groups) {
    let group
    for (const l of lots) {
      const cost = bytes(l) + 1
      if (size + cost + bytes(name) + 150 > 48000 || (!group && page.length === BATCH)) {
        await flush()
        group = null
      }
      if (!group) {
        group = { name, code, lane, lots: [] }
        page.push(group)
        size += bytes(group) + 1
      }
      group.lots.push(l)
      size += cost
    }
  }
  await flush()
  j.work = { prefix, number, index: 0, offset: 0 }
  j.stage = 'history'
}
function verifiedHistory(data, g, t) {
  const stat = sales(data, g.code)
  check(validTime(stat.statsAt, t, HISTORY_TTL), 'Статистика устарела')
  check(
    data.success !== false &&
      (data.currency ?? 'RUB') === 'RUB' &&
      (data.data.currency ?? 'RUB') === 'RUB' &&
      String(data.appid ?? 730) === '730' &&
      String(data.data.appid ?? 730) === '730' &&
      (data.data.market_hash_name ?? g.name) === g.name
  )
  const series = summarizeHistory(data, g.code, g.name, t)
  return {
    ...stat,
    series,
    version: 2,
    currency: 'RUB',
    name: g.name,
    code: g.code,
    saved: t,
    inspected: true
  }
}
function retryable(e, j) {
  return (e?.temporary || e?.retry) && j.tries < 2
}
export function engine({ db, enqueue, fetcher, now, onAssess, partsPerRun = PARTS }) {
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
    if (!a || (config != null && a.config !== config)) return false
    if (a.wait > t) {
      if (target)
        await db.change((b) => {
          if (b.wait <= t || b.config !== a.config) return false
          b.lots = b.lots.filter((l) => l.id !== target || (price && String(l.price) !== String(price)))
          b.status = 'Лот не подтверждён • ограничение источника'
          return true
        })
      return false
    }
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
    if (a.job?.schema === 22 && a.job?.until > t) {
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
    if (a.job && (a.job.schema !== 22 || !a.job.row.historyReasons)) b.job = null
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
    if (job.schema !== 22 || !job.row.historyReasons) {
      // Билеты 2.0/2.1 не содержат очереди кандидатов. Фильтры и режим владельца сохраняются.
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
    const grant = reserve(lock, t)
    lock.version++
    if (!(await db.swap(first, lock))) return false
    const b = clone(lock),
      j = b.job,
      r = j.row
    const quota = allowance(db, b, grant, now),
      dataStore = quota.charged
    let requests = 0,
      observed = null
    const get = async (path, g) => {
      quota.http(path.startsWith('v2/full-history/') && path !== catalog)
      if (g && !j.target) {
        b.cursors ??= {}
        b.cursors[g.lane] = g.name
      }
      requests++
      if (j.tries && requests === 1) r.retries++
      if (path === catalog) r.catalogReads = (r.catalogReads || 0) + 1
      if (path === manifest) r.indexReads = (r.indexReads || 0) + 1
      b.attempt = now()
      return read(fetcher, path, now)
    }
    const commit = async (delay = 0) => {
      const tm = now()
      if (tm >= lock.job.until) return false
      quota.settle()
      r.remaining = Math.max(0, r.uniqueNames - r.stats)
      r.unpriced = Math.max(0, r.stats - r.assessed)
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
      if (j.learned?.length && !j.target) {
        const prior = b.guide?.schema === 22 ? await restore(dataStore, b.guide) : []
        const recent = new Map()
        for (const entry of [...(prior || []), ...j.learned]) {
          recent.delete(entry[0])
          recent.set(entry[0], entry)
        }
        b.guide = {
          ...(await pages(
            dataStore,
            j.id + '-' + j.step + '-guide',
            [...recent.values()].slice(-900),
            3600
          )),
          schema: 22
        }
      }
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
      if (j.blocks?.length && !j.verdict) {
        j.stage = 'catalog'
        return commit(2)
      }
      return await end()
    }
    function incomplete(why) {
      note(r, why)
      r.incomplete = why
      b.status = (j.target ? 'Лот не подтверждён • ' : 'Частичная проверка • ') + why
      if (j.target) b.lots = b.lots.filter((l) => l.id !== j.target.id)
      return commit()
    }
    try {
      quota.check()
      if (j.stage === 'offer') {
        let m =
          j.index && validTime(j.index.read, now(), 15000) && j.index.left > 0
            ? await dataStore.page(j.index.key)
            : null
        if (m && validTime(m.time * 1000, now(), 270000)) j.index.left--
        else {
          m = await get(manifest)
          const stamp = inspectIndex(m)
          if (!j.target && m.items.length > PARTS * 2 && validTime(stamp, now(), 270000)) {
            const key = j.id + '-' + j.step + '-index'
            j.index = { key, read: now(), left: 3 }
            await dataStore.page(key, {
              time: m.time,
              items: m.items,
              version: m.version ?? null,
              revision: m.revision ?? null,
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
          if (e.limited || e.retry || retryable(e, j)) throw e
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
        const isCurrent = b.coverage?.at === at && b.coverage.signature === snapshotKey(m)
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
                l.key === j.target.key &&
                l.source === j.target.source &&
                l.float === j.target.float &&
                l.realInstance === j.target.realInstance
            )
          : lots
        if (j.target && !list.length) {
          const price = ids.get(j.target.id)
          j.verdict =
            price != null && Number(price) !== j.target.price
              ? 'Цена изменилась • прошлый лот снят с показа'
              : price != null
                ? 'Лот не подтверждён • вариант или условия изменились'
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
            if (e.limited || (retryable(e, j) && !e.retry)) throw e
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
              ? 'Ориентир по имени. Площадка не подтверждает заявку на конкретный вариант'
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
            r.candidates++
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
        if (!j.verdict) await collect(dataStore, j, list, ids, { part, file, at, snapshot }, below)
        save(b, list, now(), j.target?.id)
        if (b.wait > now()) return await end()
        return await tail()
      }
      if (j.stage === 'catalog') {
        const pool = await consolidate(dataStore, b, j, now())
        if (!pool) return incomplete('Очередь статистики устарела')
        if (!pool.length) return await end()
        if (j.nameOnly && r.parts > 1 && pool.some((l) => !l.hint)) {
          try {
            const book = match([...pool, ...b.lots.filter((l) => !l.bid)], await get(orders), now())
            r.quotes = book.bidAt
            r.active = book.active
            r.invalid = book.invalid
          } catch (e) {
            if (e.limited || e.retry || retryable(e, j)) throw e
            note(r, 'Заявки • ' + issue(e))
          }
        }
        const idx = (await get(catalog))?.history
        check(idx && typeof idx === 'object' && !Array.isArray(idx))
        const byName = new Map(),
          codes = new Map()
        for (const l of pool) {
          if (!validTime(l.at, now())) {
            add(r, 'Лот устарел в очереди')
            continue
          }
          const name = l.name,
            code = String(idx[name])
          if (!Object.hasOwn(idx, name) || !/^[1-9]\d{0,14}$/.test(code)) {
            add(r, 'Нет ID истории')
            continue
          }
          if (!byName.has(name)) byName.set(name, { name, code, lots: [] })
          if (codes.has(code) && codes.get(code) !== name) codes.set(code, null)
          else codes.set(code, name)
          byName.get(name).lots.push(l)
        }
        const groups = [...byName.values()].filter((g) => codes.get(g.code) === g.name)
        if (groups.length !== byName.size) note(r, 'Неоднозначный ID истории')
        const misses = [],
          guide = new Map()
        const past = await restore(dataStore, b.guide)
        if (b.guide?.schema === 22 && past) for (const item of past) guide.set(item[0], item)
        const sorted = groups.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        r.planned = sorted.length
        for (let i = 0; i < sorted.length; i += 100) {
          const part = sorted.slice(i, i + 100)
          const batch = []
          const records = await dataStore.histories(part.map((g) => g.code))
          for (let k = 0; k < part.length; k++) {
            const g = part[k],
              info = records[k]
            if (cacheValid(info, g.code, g.name, now())) {
              r.cacheHits++
              assess(b, j, g, info, now(), onAssess, batch)
            } else {
              if (info) r.invalidCache++
              misses.push(g)
            }
          }
          if (batch.length) save(b, batch, now(), j.target?.id)
        }
        const selected = chooseNames(misses, b, guide, now(), quota.historyLeft())
        r.newNames = selected.length
        if (!selected.length) return await end()
        await stageHistory(dataStore, j, selected)
        j.tries = 0
        return commit(1)
      }
      if (j.stage === 'history') {
        const w = j.work
        const groups = await dataStore.page(w.prefix + '-' + w.index)
        if (!groups?.length) return incomplete('Очередь статистики устарела')
        while (w.offset < groups.length && requests < 3 && now() - t < 18000) {
          const g = groups[w.offset]
          if (!g.lots.some((l) => validTime(l.at, now()))) {
            add(r, 'Лот устарел в очереди', g.lots.length)
            w.offset++
            continue
          }
          try {
            let info = j.previous
            if (!cacheValid(info, g.code, g.name, now())) {
              const data = await get('v2/full-history/' + g.code, g)
              info = verifiedHistory(data, g, now())
              await dataStore.history(g.code, info)
              j.previous = info
              const h = info.series,
                l = g.lots[0]
              const base =
                h?.n >= 10 && h.days >= 3
                  ? h.n24 >= 3
                    ? Math.min(h.median7, h.median24)
                    : h.median7
                  : 0
              const record = [g.name, base, l.id, l.price]
              j.learned ??= []
              j.learnedBytes = (j.learnedBytes || 0) + bytes(record) + 1
              if (j.learnedBytes < 9500) j.learned.push(record)
            }
            assess(b, j, g, info, now(), onAssess)
          } catch (e) {
            if (e.limited || e.retry || retryable(e, j) || e.parameters?.retry_after) throw e
            r.statsErrors++
            note(r, 'История • ' + (e.message === 'Статистика устарела' ? e.message : issue(e)))
            if (g.lots[0].bid) add(r, 'Нет статистики', g.lots.length)
          }
          j.tries = 0
          w.offset++
        }
        if (w.offset < groups.length) return commit(2)
        w.offset = 0
        if (++w.index < w.number) return commit(2)
        return await end()
      }
      throw Error('Этап не найден')
    } catch (e) {
      if (e.limited || e.message === 'Лимит памяти очереди') return incomplete(e.message)
      if (e.parameters?.retry_after) {
        const seconds = Math.max(1, Math.ceil(Number(e.parameters.retry_after) || 300))
        b.wait = now() + seconds * 1000
        return incomplete('Ограничение KV')
      }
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
      if (e.retry && r.parts) return incomplete(issue(e))
      if (j.stage === 'catalog' && !e.retry) {
        r.statsErrors++
        return incomplete('Каталог • ' + issue(e))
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
