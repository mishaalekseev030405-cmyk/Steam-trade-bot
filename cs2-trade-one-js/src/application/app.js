import { parseAmount, settings, evaluate, csv } from '../core/rules.js'
import { names } from '../market/demo.js'
import {
  book,
  current,
  top,
  push,
  home,
  reject,
  expire,
  reserve,
  purchase,
  closing,
  sell,
  scanResult,
  canBuy
} from './state.js'
import { screen, money } from './view.js'
export { initial, memory } from './state.js'

const defaultQueue = (d, owner, now) => ({
  user: owner,
  chat: owner,
  kind: 'private',
  source: d.source,
  epoch: d.epoch,
  due: now + current(d).settings.interval * 60000
})
function append(b, item, index) {
  b.feed.splice(index, 0, item)
}
function uniqueLot(data, id) {
  const matches = data.lots.filter((x) => x.id === id)
  return matches.length === 1 ? matches[0] : null
}
const position = (b, id) => b.positions.find((p) => p.id === id)
const freshBid = (data, p) => data.quotes.find((q) => q.name === p.name && q.key === p.key)
const safeError = (e) =>
  /^Нет связи|^Истекло время|^Повреждён JSON|^HTTP \d+|^Учебный сбой|^Нет данных|^Неверный формат|^Каталог •|^Заявки •/.test(
    e.message
  )
    ? e.message
    : 'Источник недоступен'

export function createApp({ store, clock, owner, sources, notify = append, queue = defaultQueue }) {
  let busy = false
  const allowed = (e) => !!owner && e?.user === owner && e.chat === owner && e.kind === 'private'
  const denied = { denied: true, text: 'Доступ запрещён', buttons: [] }
  const render = (d) =>
    screen(d, {
      busy,
      storage: store.label,
      backup: !!store.backup,
      live: !!sources.market,
      now: clock()
    })
  function view(notice = '') {
    let d = store.get()
    if (current(d).pending?.until <= clock()) {
      notice = store.change((s) => expire(s, clock())) || notice
      d = store.get()
    }
    return { ...render(d), notice }
  }
  function invalidate(d, stop = false) {
    d.epoch++
    const b = current(d)
    if (stop) {
      d.job = null
      b.auto = false
    } else if (d.job) d.job = queue(d, owner, clock())
    b.pending = null
  }
  const opts = (b, more) => ({ now: clock(), frame: b.frame, part: b.part, ...more })
  function active(snap, scheduled = false) {
    const d = store.get()
    return d.epoch === snap.epoch && d.source === snap.source && (!scheduled || !!d.job)
  }
  async function scan(snap, scheduled, fault) {
    if (busy) return 'Проверка уже идёт'
    busy = true
    const start = clock(),
      b = current(snap),
      source = sources[snap.source]
    try {
      let names = b.watch,
        issue = ''
      if (b.scope === 'catalog') {
        try {
          names = await source.catalog()
        } catch (e) {
          issue = 'Каталог недоступен • проверен список. ' + safeError(e)
        }
      }
      if (!active(snap, scheduled)) return 'Проверка остановлена'
      const cursor = b.cursor >= names.length ? 0 : b.cursor
      const list = names.slice(cursor, cursor + b.settings.batch)
      if (!list.length) throw Error(issue || 'Нет данных • список пуст')
      const data = await source.read(
        list,
        opts(b, { fault, canContinue: () => active(snap, scheduled) })
      )
      if (!active(snap, scheduled)) return 'Проверка остановлена'
      if (issue) data.issues.push(issue)
      const time = clock()
      const candidates = store.change((d) => {
        const target = current(d)
        const { best, partial, reasons } = scanResult(target, data, list, time, notify)
        const end = cursor + list.length
        target.cursor = end >= names.length ? 0 : end
        if (data.parts) target.part = (data.part + 1) % data.parts
        const error = !data.checked ? 'Нет данных по выбранным названиям' : ''
        target.last = {
          time,
          updated: data.updated,
          ms: time - start,
          names: data.checked,
          requested: list.length,
          lots: data.lots.length,
          total: names.length,
          end,
          count: best.length,
          partial,
          reasons,
          error
        }
        if (!error) target.lastOK = time
        target.history.push({
          time,
          type: 'scan',
          count: best.length,
          note: error || (partial ? 'Частично' : 'Партия проверена') + ' • находок ' + best.length
        })
        d.rev++
        return best
      })
      for (const q of candidates) {
        if (!active(snap, true) || !current(store.get()).auto) break
        if (canBuy(current(store.get()), q)) continue
        try {
          const data = await source.read(
            [q.name],
            opts(b, { part: q.part ?? 0, force: true, canContinue: () => active(snap, true) })
          )
          if (!active(snap, true)) break
          store.change((d) => {
            const target = current(d)
            if (!target.auto || !d.job) return
            purchase(target, q, uniqueLot(data, q.id), clock(), true)
            d.rev++
          })
        } catch (e) {
          if (active(snap, true)) store.change((d) => reject(current(d), clock(), safeError(e), q))
        }
      }
      return ''
    } catch (e) {
      if (!active(snap, scheduled)) return 'Проверка остановлена'
      const error = safeError(e)
      store.change((d) => {
        const b = current(d),
          time = clock()
        b.last = {
          time,
          error,
          partial: true,
          ms: time - start,
          names: 0,
          lots: 0,
          reasons: [[error, 1]]
        }
        b.history.push({ time, type: 'scan', count: 0, note: error })
        d.rev++
      })
      return error
    } finally {
      busy = false
      if (scheduled && active(snap, true))
        store.change((d) => {
          d.job = queue(d, owner, clock())
        })
    }
  }
  async function run(job) {
    if (!allowed(job)) return denied
    const d = store.get()
    if (
      !d.job ||
      job.source !== d.source ||
      job.epoch !== d.epoch ||
      job.due !== d.job.due ||
      job.due > clock() ||
      busy
    )
      return
    if (current(d).pending?.until <= clock()) store.change((s) => expire(s, clock()))
    return scan(d, true, false)
  }
  async function load(snap, op, id, value) {
    const b = current(snap),
      pending = b.pending,
      source = sources[snap.source]
    const p = position(b, id)
    const old =
      op === 'confirm'
        ? pending
        : op === 'sample'
          ? { name: names[0], id: '1001' }
          : op === 'sell'
            ? p
            : b.findings.find((x) => x.id === id)
    const isSale = op === 'sell' || (op === 'confirm' && pending.kind === 'sell')
    let data,
      problem = ''
    try {
      if (op === 'search')
        data = (await source.catalog())
          .filter((n) => n.toLowerCase().includes(value.toLowerCase()))
          .slice(0, 100)
      else if (!pending?.manual)
        data = await source.read(
          [old.name],
          opts(b, {
            part: old.part ?? 0,
            force: true,
            onlyBid: isSale,
            canContinue: () => active(snap) && (!pending || clock() < pending.until)
          })
        )
    } catch (e) {
      problem = safeError(e)
    }
    return store.change((d) => {
      const target = current(d),
        time = clock()
      if (!activeMatches(d, snap)) return 'Кнопка устарела'
      if (op === 'confirm') {
        if (!target.pending || target.pending.token !== pending.token || !pending.executing)
          return 'Подтверждение отменено'
        const expired = expire(d, time)
        if (expired) return expired
        target.pending = null
        d.rev++
        home(d, 'positions')
        if (pending.owner !== owner || pending.source !== d.source || pending.version !== target.version)
          return reject(target, time, 'Настройки изменились', pending)
        if (problem) return reject(target, time, problem, pending)
        if (isSale) {
          const pos = position(target, pending.id)
          const quote =
            pending.manual && d.source === 'demo'
              ? { ...pending, currency: 'RUB' }
              : pos && freshBid(data, pos)
          const reason = sell(target, pos, quote, pending, time)
          if (!reason) home(d, 'receipt')
          return reason
        }
        return (
          purchase(target, pending, uniqueLot(data, pending.id), time) ||
          'Покупка записана • ' + money(pending.cost)
        )
      }
      if (d.rev !== snap.rev) return 'Кнопка устарела'
      d.rev++
      if (problem) return reject(target, time, problem, old)
      if (op === 'search') {
        d.stack.pop()
        push(d, 'results')
        top(d).items = data
        return ''
      }
      if (isSale) {
        const q = closing(target, p, freshBid(data, p), time, false)
        return q.ok
          ? reserve(d, q, 'sell', time, owner)
          : reject(target, time, q.reason + ' • оставьте позицию открытой', p)
      }
      const found = uniqueLot(data, old.id)
      const raw = found?.name === old.name ? found : null
      const result = evaluate(raw, target.settings, time)
      if (!result.ok || target.purchased.includes(old.id)) {
        const note = target.purchased.includes(old.id)
          ? 'Этот лот уже покупали'
          : raw
            ? result.reason
            : 'Лот недоступен'
        target.findings = target.findings.filter((q) => q.id !== old.id)
        if (top(d).name === 'card') d.stack.pop()
        return reject(target, time, note, old)
      }
      target.findings = [result, ...target.findings.filter((q) => q.id !== old.id)]
      if (op === 'sample') push(d, 'card', result.id)
      return op === 'sample' ? '' : 'Расчёт обновлён'
    })
  }
  function activeMatches(d, snap) {
    return d.epoch === snap.epoch && d.source === snap.source
  }
  function updateList(d, name, remove = false) {
    const b = current(d)
    if (typeof name !== 'string' || !name.trim() || name.length > 200 || /[\x00-\x1f]/.test(name))
      return 'Проверьте название'
    if (!remove && b.watch.includes(name)) return 'Уже в списке'
    if (!remove && d.source === 'demo' && !names.includes(name)) return 'Такого названия нет в демо'
    if (remove) b.watch = b.watch.filter((x) => x !== name)
    else b.watch.push(name)
    invalidate(d)
    b.cursor = 0
    return remove ? 'Удалено из списка' : 'Добавлено в список'
  }
  async function action(e) {
    if (!allowed(e)) return denied
    if (typeof e.type !== 'string' || typeof e.id !== 'string' || !/^[\w.-]{1,120}$/.test(e.id))
      return view('Неверное событие')
    const [op, id] = e.type.split(':'),
      value = typeof e.args?.value === 'string' ? e.args.value.trim() : ''
    let plan = '',
      notice = '',
      file
    store.change((d) => {
      const b = current(d),
        time = clock(),
        page = top(d)
      if (d.seen['#' + e.id]) {
        notice = 'Событие уже обработано'
        return
      }
      if ((notice = expire(d, time))) return
      if (e.args?.rev !== d.rev || !render(d).buttons.some((x) => x.action === e.type)) {
        notice = 'Кнопка устарела'
        return
      }
      d.seen['#' + e.id] = true
      d.rev++
      if (b.pending && op !== 'confirm') {
        b.pending = null
        if (page.name === 'confirm' && !['home', 'back', 'cancel', 'to'].includes(op)) d.stack.pop()
      }
      switch (op) {
        case 'home':
          home(d)
          break
        case 'to':
          home(d, id)
          break
        case 'back':
        case 'cancel':
          if (d.stack.length > 1) d.stack.pop()
          break
        case 'page':
          page.page = Number(id)
          break
        case 'start':
          d.epoch++
          d.job = queue(d, owner, time)
          notice = 'Плановый поиск включён'
          break
        case 'pause':
          d.epoch++
          d.job = null
          notice = 'Поиск на паузе'
          break
        case 'stop':
          invalidate(d, true)
          home(d)
          notice = 'Поиск и автопокупка выключены'
          break
        case 'scan':
        case 'fault':
          if (busy) {
            notice = 'Проверка уже идёт'
            break
          }
          home(d, 'scan')
          plan = op
          break
        case 'sample':
          if (b.frame !== 0) {
            invalidate(d)
            b.frame = 0
            b.findings = []
            b.cursor = 0
          }
          plan = op
          break
        case 'next':
          invalidate(d)
          b.frame = (b.frame + 1) % 4
          b.cursor = 0
          b.findings = []
          notice = [
            'Исходный снимок',
            'Цена лота № 1001 снизилась',
            'Заявка на № 1001 исчезла',
            'Лот исчез • новая заявка 250 ₽'
          ][b.frame]
          break
        case 'open':
          push(d, 'card', id)
          break
        case 'reset':
        case 'auto':
        case 'edit':
        case 'add':
        case 'search':
        case 'manual':
        case 'position':
        case 'card':
        case 'hidden':
          push(d, op, id)
          break
        case 'clear':
          invalidate(d, true)
          d.demo = book()
          home(d)
          notice = 'Демо сброшено'
          break
        case 'source':
          invalidate(d, true)
          d.source = d.source === 'demo' ? 'market' : 'demo'
          home(d)
          notice = 'Источник изменён • поиск на паузе'
          break
        case 'scope':
          invalidate(d)
          b.scope = b.scope === 'watch' ? 'catalog' : 'watch'
          b.cursor = 0
          break
        case 'enable':
        case 'disable':
          invalidate(d)
          b.auto = op === 'enable'
          if (b.auto) d.stack.pop()
          notice = b.auto
            ? 'Автопокупка включена • действует при запущенном поиске'
            : 'Автопокупка выключена'
          break
        case 'sort':
        case 'filter':
          b[op] = id
          page.page = 0
          break
        case 'period':
          b.period = Number(id)
          break
        case 'hide':
          if (!b.hidden.includes(id)) b.hidden.push(id)
          d.stack.pop()
          notice = 'Лот скрыт'
          break
        case 'show':
          b.hidden = b.hidden.filter((x) => x !== id)
          break
        case 'watch':
          notice = updateList(d, b.findings.find((q) => q.id === id).name)
          break
        case 'remove':
          notice = updateList(d, b.watch[Number(id)], true)
          break
        case 'pick':
          notice = updateList(d, page.items[Number(id)])
          break
        case 'buy': {
          const q = b.findings.find((l) => l.id === id)
          const check = evaluate(q, b.settings, time)
          notice = check.ok
            ? reserve(d, check, 'buy', time, owner)
            : reject(b, time, check.reason + ' • перепроверьте лот', q)
          break
        }
        case 'confirm':
          if (!b.pending || b.pending.executing) {
            notice = 'Подтверждение недоступно'
            break
          }
          b.pending.executing = true
          plan = op
          break
        case 'sell':
        case 'refresh':
          plan = op
          break
        case 'submit':
          if (!value || value.length > 200) {
            notice = 'Введите значение до 200 символов'
            break
          }
          try {
            if (page.name === 'edit') {
              b.settings = settings(b.settings, page.arg, value)
              b.version++
              b.findings = []
              invalidate(d)
              d.stack.pop()
              notice = 'Сохранено • обновите находки'
            } else if (page.name === 'manual' && d.source === 'demo') {
              const p = position(b, page.arg),
                bid = parseAmount(value)
              if (!bid || bid > 100000000) throw Error('Введите от 0,01 до 1 000 000 ₽')
              const q = closing(b, p, { ...p, bid }, time, true)
              notice = q.ok ? reserve(d, q, 'sell', time, owner, true) : reject(b, time, q.reason, p)
            } else if (page.name === 'search') plan = 'search'
            else if (page.name === 'add') {
              notice = updateList(d, value)
              if (notice === 'Добавлено в список') d.stack.pop()
            }
          } catch (err) {
            notice = err.message
          }
          break
        case 'csv':
          file = { name: 'history-' + d.source + '.csv', text: csv(b.history) }
          break
        case 'backup':
        case 'restore':
          plan = op
          break
      }
    })
    if (plan) {
      const snap = store.get()
      if (plan === 'scan' || plan === 'fault') notice = await scan(snap, false, plan === 'fault')
      else if (plan === 'backup' || plan === 'restore') {
        try {
          notice = store[plan]()
        } catch {
          notice = 'Не удалось проверить копию. Действующая база не изменена.'
        }
      } else notice = await load(snap, plan, id, value)
    }
    return { ...view(notice), file }
  }
  return { action, run, view }
}
