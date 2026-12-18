// Один владелец, одно пятиминутное окно для расписания и всех кнопок.
// Резерв попадает в KV вместе с блокировкой ДО I/O. Прерывание обработчика
// может стоить незанятых мест, но не вернёт потраченную квоту.
export const LIMITS = { http: 96, history: 60, kv: 1450, ms: 260000 }
const fields = ['http', 'history', 'kv']
const empty = () => ({ http: 0, history: 0, kv: 0 })
export function reserve(s, t) {
  const j = s.job
  const period = Math.floor(t / 300000)
  if (s.budget?.period !== period) s.budget = { period, ...empty() }
  j.billed ??= empty()
  const max = { http: 3, history: j.stage === 'history' ? 3 : 0, kv: j.stage === 'catalog' ? 440 : 110 }
  const grant = empty()
  for (const key of fields) {
    const n = Math.max(0, Math.min(max[key], LIMITS[key] - s.budget[key], LIMITS[key] - j.billed[key]))
    grant[key] = n
    j.billed[key] += n
    s.budget[key] += n
  }
  return grant
}
export function allowance(db, s, grant, now) {
  const j = s.job,
    r = j.row
  const spent = { http: 0, history: 0, kv: Math.min(grant.kv, 12) }
  const limit = (reason) => {
    throw Object.assign(Error(reason), { limited: true })
  }
  function check() {
    if (grant.kv < 12) limit('Лимит KV')
    if (now() - r.started >= LIMITS.ms || now() >= j.until - 1000) limit('Лимит времени')
  }
  function charge(n) {
    check()
    if (spent.kv + n > grant.kv) limit('Лимит KV')
    spent.kv += n
    r.dataOps += n
  }
  return {
    check,
    charged: {
      page(...args) {
        charge(1)
        return db.page(...args)
      },
      readPages(ids) {
        charge(db.batched ? 1 : ids.length)
        return db.readPages(ids)
      },
      history(...args) {
        charge(1)
        return db.history(...args)
      },
      histories(ids) {
        charge(db.batched ? 1 : ids.length)
        return db.histories(ids)
      }
    },
    historyLeft() {
      return Math.max(0, Math.min(LIMITS.history - s.budget.history, LIMITS.history - j.billed.history))
    },
    http(isHistory) {
      check()
      if (
        spent.http >= grant.http ||
        (Math.floor(now() / 300000) !== s.budget.period && s.budget.http >= LIMITS.http)
      )
        limit('Лимит запросов')
      if (isHistory) {
        if (spent.history >= grant.history) limit('Лимит запросов истории')
        spent.history++
        r.historyRequests++
      }
      spent.http++
      r.requests++
    },
    settle() {
      for (const k of fields) {
        s.budget[k] -= grant[k] - spent[k]
        j.billed[k] -= grant[k] - spent[k]
      }
    }
  }
}
