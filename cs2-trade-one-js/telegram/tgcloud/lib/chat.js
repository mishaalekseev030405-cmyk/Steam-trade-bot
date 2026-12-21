import { restore } from './candidates.js'
import { classify, settings, fields, scale } from './rules.js'
import { save, views, validTime, pageUrl, bytes } from './market.js'
import { stop, PARTS } from './run.js'

export const validOwner = (id) =>
  typeof id === 'string' && /^[1-9]\d{0,15}$/.test(id) && Number.isSafeInteger(Number(id))
export function allowed(owner, from, chat) {
  return (
    validOwner(owner) &&
    chat?.type === 'private' &&
    !from?.is_bot &&
    from?.id === Number(owner) &&
    chat.id === Number(owner)
  )
}
const number = (n) => String(n).replace('.', ',')
const rub = (n) => number((n / 100).toFixed(2).replace(/\.00$/, '')) + ' ₽'
const date = (n) => (n ? new Date(n + 14400000).toISOString().slice(0, 19).replace('T', ' ') : '—')
const age = (n, now) =>
  Math.floor((now - n) / 60000) + ' мин ' + (Math.floor((now - n) / 1000) % 60) + ' с'
const btn = (text, callback_data) => ({ text, callback_data })
const kinds = { all: 'Все', skin: 'Скины', case: 'Кейсы' }
const scope = (s) => (s.scope === 'all' ? 'Весь каталог' : 'Только мой список')
const mode = (s) => (s.on ? 'Поиск включён' : 'Пауза')
const field = (s, k) => fields[k][0] + ' · ' + number(s.f[k] / scale(k)) + ' ' + fields[k][1]
function state(s, now, found) {
  if (s.job && s.job.until <= now) return 'Проверка прервана. Можно повторить.'
  if (!s.job && s.last && !validTime(s.last.at, now) && !s.failed) return 'Данные устарели'
  if (s.status.startsWith('По истории •')) return 'Свежих оценок · ' + views(s, now).history.length
  if (s.status.startsWith('Свежих находок') && !found.length) return 'Нет свежих находок'
  return s.status
}
function progress(s) {
  const l = s.job?.row || s.last,
    c = s.coverage
  if (!l) return 'Ожидается первая проверка'
  const ready = l && (!s.job || s.job.stage !== 'offer')
  return [
    'Части снимка · ' + (c ? c.seen.length + '/' + c.total : '—'),
    ready
      ? 'Разных имён · ' + (l.uniqueNames || 0) + '   Оценено имён · ' + (l.assessed ?? '—')
      : 'Идёт сбор данных о лотах',
    ready
      ? 'Осталось проверить · ' + (l.remaining ?? '—') + '   Без расчёта · ' + (l.unpriced ?? '—')
      : ''
  ]
    .filter(Boolean)
    .join('\n')
}
function emptyReason(s, now, op) {
  const r = s.job?.row || s.last
  if (s.wait > now) return 'Ограничение источника. Повтор после ' + date(s.wait) + ' по Самаре.'
  if (s.failed) return 'Источник недоступен. ' + s.failed
  if (!r) return 'Проверка ещё не проводилась.'
  if (!s.job && !validTime(r.at, now)) return 'Данные устарели.'
  if (r.incomplete) return 'Частичная проверка • ' + r.incomplete
  if (s.job) return 'Проверка продолжается.'
  if (!r.filtered) return 'В прочитанных частях нет лотов по вашим фильтрам.'
  if (op === 'found') return r.orderNote && !r.exact ? r.orderNote : 'Нет подходящих точных заявок.'
  if (op === 'raw') return 'Среди просмотренных лотов нет других свежих предложений.'
  if (r.statsErrors && !r.stats) return 'История продаж недоступна.'
  if (!r.stats && r.newNames === 0 && r.planned)
    return 'Лимит новых запросов исчерпан. Будут проверены в следующих циклах.'
  if (!r.assessed) return 'Недостаточно данных о недавних продажах.'
  if (s.hidden?.length && views({ ...s, hidden: [] }, now).history.length)
    return 'Подходящие лоты скрыты до снижения цены.'
  if (r.historyReasons?.['Ниже порога'])
    return 'В проверенных вариантах разница или доходность ниже порога.'
  return 'Нет совпадений по заданным порогам.'
}
function status(s, now, found, raw, history, details = false) {
  const l = s.job?.row || s.last,
    c = s.coverage
  const lines = [
    mode(s) + ' · Самара (UTC+4)',
    state(s, now, found),
    'Успешное чтение · ' + date(s.lastOK),
    progress(s),
    'Свежих вариантов · ' + (found.length + history.length),
    'По заявкам · ' + found.length + '   По истории · ' + history.length + '   Лоты · ' + raw.length
  ]
  if (!details) {
    if (s.request) lines.push('В очереди перепроверка № ' + s.request.id)
    if (!s.job && s.last && !validTime(s.last.at, now)) lines.push('Данные последнего чтения устарели')
    if (c && c.seen.length < c.total) lines.push('Частичная проверка снимка')
    if (!found.length && !history.length) lines.push(emptyReason(s, now, 'history'))
    if (l?.errors.length) lines.push(...l.errors)
    if (s.failed) lines.push(s.failed)
    lines.push(
      'Всего проверено строк · ' + s.checked,
      'Следующая попытка · ' +
        (s.job
          ? 'проверка идёт'
          : s.on
            ? date(Math.ceil(Math.max(now + 1, s.wait) / 300000) * 300000)
            : 'по кнопке')
    )
    if (s.wait > now) lines.push('Повтор не раньше ' + date(s.wait))
    return [...new Set(lines)].join('\n')
  }
  lines.push('Последнее обращение · ' + date(s.attempt))
  if (s.request) lines.push('В очереди перепроверка № ' + s.request.id)
  if (s.lastOK && s.last && !validTime(s.last.at, now)) lines.push('Данные последнего чтения устарели')
  if (l) {
    const fresh = validTime(l.quotes, now)
    lines.push(
      '',
      'Текущая проверка · ' + date(l.started),
      'Снимок · ' + date(l.at) + (l.at && l.at <= now ? ' · ' + age(l.at, now) : ''),
      'Разных имён · ' + (l.uniqueNames || 0) + '   Запросов · ' + (l.requests || 0),
      'Запросов истории · ' + (l.historyRequests || 0) + '   Повторов · ' + (l.retries || 0),
      'Разновидностей · ' + (l.variants || 0) + '   Конфликтов ID · ' + (l.conflicts || 0),
      'Прочитано историй · ' + l.stats + '   Операций с данными KV · ' + (l.dataOps || 0),
      'Сводок · ' +
        (l.summaries || 0) +
        '   Из кэша · ' +
        (l.cacheHits || 0) +
        '   По истории проверено вариантов · ' +
        (l.evaluated || 0),
      'Заявки · ' + date(l.quotes) + (l.quotes && !fresh ? ' (устарели)' : ''),
      'Свежих заявок · ' + (fresh ? l.active : 0) + '  С точным ключом · ' + (fresh ? l.exact : 0),
      'Невалидных заявок · ' + l.invalid,
      'Прочитано частей · ' + l.parts + ' из ' + l.attempts + ' попыток',
      'Проверено предложений · ' + l.count + '   По фильтрам · ' + l.filtered,
      'Точных совпадений · ' +
        l.matched +
        '   Историй · ' +
        l.stats +
        '   Ошибок истории · ' +
        l.statsErrors
    )
    if (l.orderNote && !lines.includes(l.orderNote)) lines.push(l.orderNote)
    if (Object.keys(l.reasons).length)
      lines.push('', 'Причины исключения', ...Object.entries(l.reasons).map(([k, n]) => k + ' · ' + n))
    if (Object.keys(l.historyReasons || {}).length)
      lines.push('По истории', ...Object.entries(l.historyReasons).map(([k, n]) => k + ' · ' + n))
    if (l.errors.length) lines.push('', 'Сбои при чтении', ...l.errors)
  }
  if (c) {
    lines.push(
      '',
      (c.seen.length < c.total ? 'Частичная проверка' : 'Снимок прочитан') +
        ' · ' +
        c.seen.length +
        '/' +
        c.total +
        ' частей снимка ' +
        date(c.at),
      'Полных снимков · ' + s.rounds + '   Пропусков частей · ' + s.missed,
      'Оценка на ' +
        c.total +
        ' частей · около ' +
        Math.ceil(c.total / PARTS) * 5 +
        ' мин по окнам расписания'
    )
    lines.push(
      'Фактическое время на объём в один оборот · ' +
        (s.elapsed ? Math.ceil(s.elapsed / 1000) + ' с (снимки могут различаться)' : 'замер идёт')
    )
  }
  if (s.failed && !l?.errors.includes(s.failed)) lines.push(s.failed)
  lines.push(
    'Всего проверено строк · ' + s.checked,
    'В выдаче до 40 по заявкам, 25 по истории и 30 лотов.'
  )
  const due = s.job?.until > now ? s.job.due : 0
  const cron = Math.ceil(Math.max(now + 1, s.wait) / 300000) * 300000
  lines.push(
    'Следующая попытка · ' +
      (due ? (due > now ? date(due) : 'задача в работе') : s.on ? date(cron) : 'по кнопке')
  )
  if (s.wait > now) lines.push('Повтор не раньше ' + date(s.wait))
  return lines.join('\n')
}
const signed = (n) => (n > 0 ? '+' : '') + rub(n)
const roi = (n) => number(Number(n.toFixed(2))) + '%'
function historyCard(q, f, now) {
  const x = q.scenario,
    h = q.series
  const lines = [
    q.name + ' · № ' + q.id,
    'Покупка ' + rub(q.price) + ' · оценка продажи ' + rub(x.gross),
    'Чистая выручка ' + rub(x.net) + ' · разница ' + signed(x.diff) + ' (' + roi(x.roiPct) + ')',
    'Безубыточность ' + rub(x.breakEven) + ' · при снижении ещё на 10% ' + signed(x.stressDiff),
    'Комиссия ' +
      number(f.fee / 100) +
      '% · ' +
      rub(x.fee) +
      ' · затраты ' +
      rub(f.buyCost) +
      ' / ' +
      rub(f.sellCost),
    'Медиана за 7 дней ' + rub(h.median7) + ' · ' + h.sales + ' продаж',
    'Выборка ' + h.n + ' цен за ' + h.days + ' дн. UTC' + (h.partial ? ' · неполный период' : ''),
    x.thinDay
      ? 'За сутки мало цен (' + h.n24 + '). Использована недельная медиана.'
      : 'Медиана за сутки ' + rub(h.median24) + ' · ' + h.n24 + ' цен',
    'База ' + rub(x.base) + ' · запас 5%',
    x.otherAsk
      ? 'Другой лот в этом снимке · ' + rub(x.otherAsk)
      : 'Сравнение ограничено. В просмотренных частях нет второго сопоставимого лота.',
    'Оценка по прошлым продажам. Покупатель не подтверждён.',
    'Лот · ' + date(q.at) + ' по Самаре · ' + age(q.at, now),
    'История · ' + date(h.at) + ' по Самаре · ' + q.key,
    'Возраст истории · ' + age(h.at, now),
    'Сверьте ID ' + q.id + ' и цену на странице предмета.',
    'Источник · Market.CSGO' + (q.source ? ' / ' + q.source : ''),
    q.tradableAt
      ? 'Ограничение до ' + date(q.tradableAt) + ' по Самаре.'
      : 'Срок перепродажи неизвестен.'
  ]
  if (q.hint) lines.push('Ориентир по имени · ' + rub(q.hint) + ' × ' + q.hintVolume)
  return lines.join('\n')
}
function card(q, f, now) {
  if (q.kind === 'history') return historyCard(q, f, now)
  const wear = q.name.match(/\(([^()]+)\)$/)?.[1] || 'не применяется'
  const special = q.name.includes('StatTrak™')
    ? 'StatTrak™'
    : q.name.startsWith('Souvenir ')
      ? 'Souvenir'
      : 'обычный'
  const lines = [
    q.name,
    'Состояние · ' + wear + (q.float == null ? '' : ' · float ' + q.float),
    'Вариант · ' + special + ' · ' + q.key,
    'Лот № ' + q.id + ' · продавец ' + rub(q.price),
    'Снимок ' + date(q.at) + ' по Самаре · ' + age(q.at, now)
  ]
  if (q.bid)
    lines.push('Заявка покупателя · ' + rub(q.bid) + ' × ' + q.volume + ' · ' + age(q.bidAt, now))
  else {
    lines.push('Точная заявка покупателя не подтверждена')
    if (q.hint)
      lines.push(
        'Ориентир по имени · ' + rub(q.hint) + ' × ' + q.hintVolume + ' · ' + age(q.hintAt, now)
      )
  }
  lines.push(
    'Продажи за 7 дней · ' + (q.sales == null ? 'нет данных' : q.sales + ' · ' + age(q.statsAt, now)),
    'Комиссия по оценке · ' + number(f.fee / 100) + '%' + (q.ok ? ' (' + rub(q.fee) + ')' : ''),
    'Доп. расходы · покупка ' + rub(f.buyCost) + ' / продажа ' + rub(f.sellCost)
  )
  if (q.ok)
    lines.push(
      'Всего расходов на покупку · ' + rub(q.cost),
      'Чистая выручка · ' + rub(q.net),
      'Расчётная прибыль +' + rub(q.profit) + ' · ' + number(q.roi.toFixed(2)) + '%'
    )
  else {
    lines.push('Вне находок · ' + q.reason)
    if (q.scenario?.gross)
      lines.push(
        'Оценка по прошлым продажам. Покупатель не подтверждён.',
        'Оценка продажи ' +
          rub(q.scenario.gross) +
          ' · разница ' +
          signed(q.scenario.diff) +
          ' (' +
          roi(q.scenario.roiPct) +
          ')'
      )
    else lines.push('Выручка, прибыль и доходность не подтверждены.')
    if (q.scenario?.shortfall)
      lines.push('Не хватило ' + rub(q.scenario.shortfall) + ' чистой разницы до обоих порогов.')
  }
  lines.push(
    q.tradableAt
      ? 'Ограничение до ' + date(q.tradableAt) + ' по Самаре.'
      : 'Срок перепродажи неизвестен.',
    'Сверьте ID ' + q.id + ' и цену на странице предмета. Заявка может исчезнуть.'
  )
  return lines.join('\n')
}
const markup = (text, rows) => ({
  text: text.slice(0, 4050),
  link_preview_options: { is_disabled: true },
  reply_markup: { inline_keyboard: rows }
})
function rateOrder(a, b) {
  const first = a.scenario || a,
    second = b.scenario || b
  const x = BigInt(first.diff ?? first.profit) * BigInt(second.cost)
  const y = BigInt(second.diff ?? second.profit) * BigInt(first.cost)
  return x > y ? -1 : x < y ? 1 : 0
}
async function lookup(db, s, now, cmd) {
  const [, position, nonce, back] = cmd.split(':'),
    q = s.search
  const cancel = [btn('Поиск по названию', 'edit:query|' + s.config), btn('Главная', 'home')]
  const expired = () => markup('Список устарел. Повторите поиск после проверки.', [cancel])
  if (!q || !validTime(q.at, now) || !q.ref || (nonce && nonce !== String(q.nonce))) return expired()
  const cached = await restore(db, q.ref)
  if (!cached) return expired()
  const names = cached.filter((n) => n.toLowerCase().includes(q.term)).sort()
  const rows = []
  const a = views(s, now)
  const visible = [...a.found, ...a.history, ...a.raw]
  if (cmd.startsWith('pick:')) {
    const name = names[Number(position)]
    if (!name) return expired()
    if (s.watch.includes(name)) rows.push([btn('Мой список', 'watch')])
    else rows.push([btn('В мой список', 'remember:' + position + ':' + q.nonce + '|' + s.config)])
    rows.push([btn('Назад', 'lookup:' + Number(back) + ':' + q.nonce), btn('Главная', 'home')])
    return markup(
      name + '\nСвежей карточки в выдаче нет. Название можно добавить для приоритетной проверки.',
      rows
    )
  }
  const total = Math.max(1, Math.ceil(names.length / 5))
  const page = Math.min(/^\d+$/.test(position) ? Number(position) : 0, total - 1)
  const move = (i) => 'lookup:' + i + ':' + q.nonce
  for (let i = page * 5; i < Math.min(names.length, page * 5 + 5); i++) {
    const name = names[i],
      l = visible.find((v) => v.name === name)
    rows.push([
      l
        ? btn(
            rub(l.price) + ' · ' + name.slice(0, 44),
            'item:' + l.id + ':lookup:' + page + ':' + l.price
          )
        : btn(name.slice(0, 54), 'pick:' + i + ':' + q.nonce + ':' + page)
    ])
  }
  const nav = []
  if (page) nav.push(btn('‹ Назад', move(page - 1)))
  if (page + 1 < total) nav.push(btn('Далее ›', move(page + 1)))
  if (nav.length) rows.push(nav)
  rows.push(cancel)
  return markup(
    'Поиск «' +
      q.term +
      '» · ' +
      names.length +
      ' совпадений · ' +
      (page + 1) +
      '/' +
      total +
      (names.length
        ? '\nЦена рядом с именем означает, что есть свежая карточка.'
        : '\nСовпадений в просмотренных частях нет.'),
    rows
  )
}
export function screen(s, cmd, now, note = '') {
  const { found, raw, history } = views(s, now),
    f = s.f
  let text = '',
    rows = []
  const back = [btn('Главная', 'home')]
  const [op, v, sel, p, price] = cmd.split(':')
  const change = (title, data) => btn(title, data + '|' + s.config)
  const filters = Object.entries(kinds).map(([k, n]) =>
    change((s.type === k ? '✓ ' : '') + n, 'kind:' + k)
  )
  const pages = (a) => {
    const count = Math.max(1, Math.ceil(a.length / 5))
    const page = Math.min(/^\d+$/.test(v) ? Number(v) : 0, count - 1)
    text += ' · ' + (page + 1) + '/' + count
    const nav = []
    if (page > 0) nav.push(btn('‹ Назад', op + ':' + (page - 1)))
    nav.push(btn('Обновить', op + ':' + page))
    if (page + 1 < count) nav.push(btn('Далее ›', op + ':' + (page + 1)))
    return { page, nav }
  }
  if (['history', 'found', 'raw'].includes(op)) {
    const a = op === 'raw' ? raw : op === 'history' ? history : found
    text =
      op === 'raw'
        ? 'Лоты без подтверждённой выгоды'
        : op === 'history'
          ? 'По истории · оценки'
          : 'По заявкам · после комиссии'
    const byRate = op !== 'raw' && s.sort === 'roi'
    if (byRate) a.sort(rateOrder)
    const { page, nav } = pages(a)
    if (!a.length) {
      text += '\nНет свежих результатов. ' + emptyReason(s, now, op)
      if (op === 'found') {
        text += '\nОткройте «По истории».'
        rows.push([btn('По истории', 'history')])
      }
      if (s.last) text += '\n' + progress(s)
      rows.push([change('Проверить сейчас', 'scan'), btn('Статус', 'status')])
    }
    const nearest = op === 'raw' ? a.filter((l) => l.near) : []
    if (page === 0 && nearest.length)
      text += '\nБлиже всего к порогам из проверенных. Покупатель не подтверждён.'
    if (op === 'history' && a.length) text += '\nОценка по прошлым продажам. Покупатель не подтверждён.'
    for (const q of a.slice(page * 5, page * 5 + 5)) {
      rows.push([
        btn(
          (nearest.includes(q)
            ? rub(q.price) + ' · не хватило ' + rub(q.scenario.shortfall)
            : byRate
              ? roi(q.scenario?.roiPct ?? q.roi)
              : q.ok
                ? '+' + rub(q.profit)
                : q.kind === 'history'
                  ? signed(q.scenario.diff)
                  : rub(q.price)) +
            ' · ' +
            q.name.slice(0, 48),
          'item:' + q.id + ':' + op + ':' + page + ':' + q.price
        )
      ])
    }
    if (op !== 'raw' && a.length > 1)
      rows.push([
        change(byRate ? 'По разнице' : 'По доходности', 'sort:' + op + ':' + (byRate ? 'diff' : 'roi'))
      ])
    rows.push(nav, back)
  } else if (op === 'item') {
    const q = [...found, ...history, ...raw].find(
      (l) => l.id === v && (!price || String(l.price) === price)
    )
    if (!q) text = 'Лот устарел, изменился или не подтверждён'
    else {
      text = card(q, f, now)
      const actions = [change('Перепроверить', 'again:' + v + ':' + q.price)]
      if (!s.watch.includes(q.name)) actions.push(change('В мой список', 'follow:' + v + ':' + q.price))
      else actions.push(btn('Мой список', 'watch'))
      rows.push(actions)
      rows.push([change('Скрыть до снижения цены', 'hide:' + q.id + ':' + q.price)])
      const url = pageUrl(q.name)
      if (url) rows.push([{ text: 'Открыть предмет · Market.CSGO', url }])
    }
    rows.push([
      btn(
        'Назад',
        (['raw', 'history', 'lookup'].includes(sel) ? sel : 'found') + ':' + (Number(p) || 0)
      ),
      ...back
    ])
  } else if (op === 'status' || op === 'details') {
    text = status(s, now, found, raw, history, op === 'details')
    rows = [
      [btn('Обновить', op), op === 'details' ? btn('Кратко', 'status') : btn('Подробности', 'details')],
      [change('Проверить сейчас', 'scan')],
      [btn('По заявкам', 'found'), btn('По истории', 'history'), btn('Лоты', 'raw')],
      back
    ]
  } else if (op === 'watch') {
    text = 'Мой список (' + s.watch.length + '/100)'
    const { page, nav } = pages(s.watch)
    text += '\n' + scope(s) + ' · ' + kinds[s.type]
    for (const [idx, n] of s.watch.slice(page * 5, page * 5 + 5).entries()) {
      const i = idx + page * 5 + 1
      text += '\n' + i + '. ' + n
      rows.push([change('Убрать ' + i + ' · ' + n.slice(0, 42), 'remove:' + i)])
    }
    rows.push(
      nav,
      [change('Добавить предмет', 'edit:add')],
      [change('Весь каталог', 'scope:all'), change('Только мой список', 'scope:watch')],
      filters,
      back
    )
  } else if (op === 'settings') {
    text =
      'Настройки · ' +
      scope(s) +
      '\nНажмите на параметр, затем отправьте число. Комиссия указана для расчёта. Нужны оба порога прибыли и доходности.'
    rows = [filters]
    if (s.hidden?.length) rows.push([change('Вернуть скрытые · ' + s.hidden.length, 'unhide')])
    for (const k of Object.keys(fields)) rows.push([change(field(s, k), 'edit:' + k)])
    rows.push(back)
  } else if (op === 'prompt' && s.draft) {
    const adding = s.draft === 'add'
    text =
      s.draft === 'query'
        ? 'Введите часть названия, например Prisma или AK-47. Поиск использует список последней проверки.'
        : adding
          ? 'Введите точное market_hash_name, например Prisma Case или AK-47 | Slate (Field-Tested).'
          : field(s, s.draft) +
            '\nВведите новое число. ' +
            (s.draft === 'sales' ? 'Только целое.' : 'До двух цифр после запятой.')
    rows = [[btn('Отмена', s.draft === 'query' ? 'home' : adding ? 'watch' : 'settings')]]
  } else {
    text = [
      'CS2 Trade One · ' + mode(s),
      scope(s) + ' · ' + kinds[s.type],
      rub(f.min) + ' – ' + rub(f.max) + ' · прибыль от ' + rub(f.profit),
      s.on ? 'Каждые 5 минут проверяется часть рынка.' : 'Проверка только по кнопке.',
      'Последнее успешное чтение · ' + date(s.lastOK) + ' по Самаре',
      progress(s),
      'Свежих вариантов · ' + (found.length + history.length),
      state(s, now, found)
    ].join('\n')
    rows = [
      [btn('По заявкам · ' + found.length, 'found'), btn('По истории · ' + history.length, 'history')],
      [btn('Лоты · ' + raw.length, 'raw'), btn('Мой список', 'watch')],
      [change('Поиск по названию', 'edit:query')],
      [change('Проверить сейчас', 'scan'), btn('Статус', 'status')],
      [btn('Настройки', 'settings'), s.on ? change('Пауза', 'pause') : change('Продолжить', 'resume')]
    ]
  }
  return markup((note ? note + '\n\n' : '') + text, rows)
}
function apply(b, key, value, extra, arg, now) {
  if (key === 'pause') {
    stop(b)
    return
  }
  if (key === 'resume') {
    if (b.on) throw Error('Поиск уже включён')
    b.on = true
    b.started = now
    b.lastTick = now
    b.status = 'Поиск возобновлён'
    return
  }
  if (key === 'sort') {
    if (!['history', 'found'].includes(value) || !['diff', 'roi'].includes(extra))
      throw Error('Неизвестный порядок')
    b.sort = extra
    return
  }
  if (key === 'unhide') {
    b.hidden = []
    return
  }
  if (key === 'hide') {
    const item = b.lots.find((l) => l.id === value && String(l.price) === extra && validTime(l.at, now))
    if (!item) throw Error('Лот устарел или изменился')
    b.hidden ??= []
    if (b.hidden.length >= 100) throw Error('Скрыто 100 лотов. Верните их через настройки.')
    b.hidden = b.hidden.filter(([id]) => id !== item.id)
    b.hidden.push([item.id, item.price])
    return
  }
  if (key === 'set') {
    const [field, raw, ...rest] = arg.split(/\s+/)
    if (!raw || rest.length || !Object.hasOwn(fields, field))
      throw Error('Пример команды /set profit 60')
    b.f = settings(b.f, field, raw)
  } else if (key === 'kind' && Object.hasOwn(kinds, value)) b.type = value
  else if (key === 'scope' && ['all', 'watch'].includes(value)) {
    if (value === 'watch' && !b.watch.length) throw Error('Сначала добавьте предмет')
    b.scope = value
  } else if (key === 'add' || key === 'follow') {
    const item =
      key === 'follow'
        ? b.lots.find((x) => x.id === value && String(x.price) === extra && validTime(x.at, now))
        : null
    const name = key === 'follow' ? item?.name : arg
    if (!classify(name))
      throw Error('Проверьте точное название кейса или скина с износом. Особые узоры исключены.')
    if (b.watch.length >= 100 || bytes([...b.watch, name]) > 12000 || b.watch.includes(name))
      throw Error('Список заполнен или предмет уже добавлен')
    b.watch.push(name)
    if (b.scope === 'all') return
  } else if (key === 'del' || key === 'remove') {
    const text = key === 'del' ? arg : value
    const i = /^\d+$/.test(text) ? Number(text) - 1 : b.watch.indexOf(text)
    if (i < 0 || i >= b.watch.length) throw Error('Такого предмета в списке нет')
    b.watch.splice(i, 1)
    if (b.scope === 'all') return
    if (!b.watch.length) {
      stop(b)
      b.scope = 'all'
    }
  } else throw Error('Проверьте параметры команды')
  b.job = null
  b.request = null
  // Пересчёт по сохранённым первичным данным, без переноса прежнего результата.
  b.lots = b.lots.filter((l) => l.series)
  save(b, [], now)
  b.named = null
  b.search = null
  b.coverage = null
  b.rotation = null
  b.elapsed = 0
  b.rounds = 0
  b.status = b.on ? 'Условия изменены. Нужна новая проверка' : 'Пауза. Условия изменены'
}
export async function action(ctx, raw, source = 'direct') {
  const { db, worker, now } = ctx
  const text = String(raw || '').trim()
  const command = text.split(/\s+/)[0]
  let arg = text.slice(command.length).trim()
  let [cmd, ver] = command.split('@')[0].replace(/^\//, '').split('|')
  let note = ''
  const first = cmd === 'start' && text.startsWith('/') && (await db.init())
  let s = await db.get()
  if (!s) return { text: 'Для начала отправьте /start' }
  if (first) {
    await worker.start('manual')
    s = await db.get()
  }
  const draft = source === 'message' && !text.startsWith('/') ? s.draft : ''
  if (source === 'message' && !text.startsWith('/')) {
    if (!draft) return null
    cmd = draft === 'query' ? 'find' : draft === 'add' ? 'add' : 'set'
    arg = cmd !== 'set' ? text : draft + ' ' + text
    ver = String(s.config)
  }
  let [key, value, extra] = cmd.split(':')
  if (['lookup', 'pick'].includes(key)) return lookup(db, s, now(), cmd)
  if (key === 'find') {
    const term = arg.trim().toLowerCase()
    if (!term || term.length > 80 || /[\u0000-\u001f]/.test(term))
      return markup('Введите от 1 до 80 символов названия.', [[btn('Главная', 'home')]])
    s = await db.change((b) => {
      if (draft && (b.draft !== draft || String(b.config) !== ver)) return false
      b.search = { term, ref: b.named || null, nonce: b.version + 1, at: b.named?.at || 0 }
      b.draft = ''
      return true
    })
    return lookup(db, s, now(), 'lookup:0')
  }
  const guarded = [
    'pause',
    'resume',
    'add',
    'del',
    'follow',
    'kind',
    'scope',
    'set',
    'remove',
    'remember',
    'hide',
    'unhide',
    'sort',
    'edit',
    'again',
    'scan'
  ].includes(key)
  if (guarded && (source === 'button' || ver != null) && ver !== String(s.config))
    return screen(s, 'home', now(), 'Кнопка устарела. Выберите действие заново.')
  if (key === 'remember') {
    const q = s.search
    if (!q || String(q.nonce) !== extra || !validTime(q.at, now()))
      return screen(s, 'home', now(), 'Список устарел')
    const names = await restore(db, q.ref)
    arg = names?.filter((n) => n.toLowerCase().includes(q.term)).sort()[Number(value)]
    if (!arg) return screen(s, 'home', now(), 'Список устарел')
  }
  if (key === 'scan' || key === 'again') {
    const ok = await worker.start('manual', key === 'again' ? value : '', extra || '', 0, s.config)
    cmd = 'status'
    note = ok
      ? 'Задача поставлена. Нажмите «Обновить» через несколько секунд.'
      : 'Идёт проверка, лот устарел или действует ограничение источника.'
    s = await db.get()
  } else if (guarded) {
    cmd =
      key === 'hide'
        ? 'home'
        : key === 'sort'
          ? value
          : ['kind', 'set', 'unhide'].includes(key)
            ? 'settings'
            : ['pause', 'resume'].includes(key)
              ? 'home'
              : 'watch'
    try {
      s = await db.change((b) => {
        if ((ver != null && ver !== String(b.config)) || (draft && draft !== b.draft))
          throw Error('Форма устарела. Выберите действие заново.')
        if (key === 'edit') {
          if (!['query', 'add'].includes(value) && !Object.hasOwn(fields, value))
            throw Error('Неизвестный параметр')
          b.draft = value
        } else {
          if (key === 'remember' && String(b.search?.nonce) !== extra) throw Error('Список устарел')
          apply(b, key === 'remember' ? 'add' : key, value, extra, arg, now())
          b.draft = ''
          b.config++
        }
        return true
      })
      if (key === 'resume' && s?.on) {
        await worker.start('manual', '', '', 0, s.config)
        s = await db.get()
      }
      if (key === 'edit') cmd = 'prompt'
      else if (key === 'hide') note = 'Лот скрыт до снижения цены. Вернуть можно в настройках.'
      else note = s.on ? 'Сохранено' : 'Сохранено · поиск на паузе'
    } catch (e) {
      note = /[А-Яа-я]/.test(e.message) ? e.message.slice(0, 120) : 'Не удалось сохранить. Повторите.'
      if (draft) cmd = 'prompt'
    }
  } else if (s.draft)
    s = await db.change((b) => {
      if (b.draft !== s.draft) return false
      b.draft = ''
      return true
    })
  return screen(s, cmd, now(), note)
}
