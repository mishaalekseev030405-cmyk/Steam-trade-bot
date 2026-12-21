import { randomBytes } from 'node:crypto'
import { parseAmount } from '../tgcloud/lib/rules.js'
import { DAY, fields, need, open, risk, totals, plan, reason } from './strategy.mjs'

const btn = (text, data) => ({ text, callback_data: 't:' + data })
const home = { text: 'Поиск', callback_data: 'home' }
const back = () => [btn('Автоторговля', 'menu'), home]
const yes = 'Подтверждаю реальные сделки'
const money = (n) => (Number.isSafeInteger(n) ? (n / 100).toFixed(2).replace('.', ',') + ' ₽' : '—')
const pct = (n) => (Number.isFinite(n) ? n.toFixed(2).replace('.', ',') + '%' : '—')
const date = (n) => new Date(n + 14400000).toISOString().slice(0, 19).replace('T', ' ') + ' Самара'
const mode = (c) =>
  ({
    stop: 'Остановлена',
    pause: 'Покупки на паузе, продажи работают',
    run: 'Включена • реальные деньги'
  })[c.mode]
const show = (text, rows = [back()]) => ({
  text: text.slice(0, 4000),
  reply_markup: { inline_keyboard: rows }
})
const limits = (c) =>
  Object.entries(fields).map(
    ([k, [title, u]]) =>
      title +
      ' · ' +
      (c[k] == null
        ? 'не задано'
        : u === '₽'
          ? money(c[k])
          : u === '%'
            ? pct(c[k] / 100)
            : c[k] + ' ' + u)
  )
const route = (c) =>
  c.route === 'STEAM'
    ? 'Steam • нужен личный ключ Steam Web API для чтения истории на VPS и MarketApp онлайн с продажами и подтверждениями. Примите обмен за 5 минут. Защита около 7 дней. При продаже подтвердите передачу за 5 минут. Зачисление через 7–8 дней.'
    : c.route === 'ALFASKIN'
      ? 'Альфаскины • цифровой предмет. Нужен связанный аккаунт Alfaskins. Подтвердите выставление на Alfaskins, если запрошено. Нет вывода в Steam.'
      : 'Выберите Steam или Альфаскины.'
const names = {
  buy: 'Проверяю списание',
  receiving: 'Получение',
  locked: 'Защита обмена Steam',
  held: 'В инвентаре',
  listing: 'Проверяю выставление',
  listed: 'На продаже',
  repricing: 'Сверяю цену',
  transfer: 'Передача',
  settling: 'Продан · деньги на удержании',
  closed: 'Зачислено',
  refund: 'Отменено, возврат учтён',
  rejected: 'Отклонено',
  review: 'Нужна сверка'
}
function duration(q) {
  if (!q?.days) return ''
  return [
    'За неделю в расчёте ' + q.volume + ' продаж · разброс ' + pct(q.volatility / 100),
    'После разблокировки ориентир ' + money(q.gross) + '. Сегодняшний покупатель может уйти.',
    'Деньги заняты ориентировочно ' +
      q.capitalDays +
      '–' +
      q.capitalMax +
      ' дн. Защита 7 дней, ожидание продажи около ' +
      q.waitDays +
      ' дн., зачисление ещё 7–8 дней. Срок может увеличиться.'
  ].join('\n')
}
function reversal(r) {
  if (!r) return ''
  return [
    r.returnedTo === 'owner'
      ? 'Предмет возвращён вам · ID ' + r.asset
      : r.returnedTo === 'previous'
        ? 'Предмет вернулся прежнему владельцу.'
        : r.returnedTo === 'not_delivered'
          ? 'Передачи предмета не зафиксировано.'
          : 'Получатель возврата пока не подтверждён.',
    r.cashVerified ? 'Движение денег подтверждено балансом.' : 'Движение денег требует сверки.',
    r.side === 'sell' ? 'Компенсация по операции ' + money(r.compensation) : 'Штраф ' + money(r.penalty)
  ].join('\n')
}
function position(p, c, now) {
  const days = Math.floor((now - p.created) / DAY)
  const step =
    p.state === 'receiving'
      ? p.lot.source === 'STEAM'
        ? 'Проверьте Steam и MarketApp. Жду историю обмена с новым ID. До снятия защиты продать нельзя.'
        : 'Проверьте получение в Alfaskins.'
      : p.state === 'transfer'
        ? 'Срочно проверьте передачу в MarketApp и Steam.'
        : p.state === 'listing' && p.lot.source === 'ALFASKIN'
          ? 'Проверьте запрос на подтверждение на Alfaskins.'
          : ''
  return [
    p.lot.name + ' · ' + p.lot.source,
    'Лот ' + p.lot.id + ' · ' + names[p.state],
    p.asset || p.proof ? 'ID предмета при получении ' + (p.asset || p.proof) : '',
    p.steamTrade ? 'Подтверждённый обмен Steam № ' + p.steamTrade : '',
    p.listing ? 'Продажа № ' + p.listing : '',
    'Создано ' + date(p.created) + ' · ' + days + ' дн.',
    p.receivedAt && p.lot.source === 'STEAM'
      ? (p.receiptSource === 'offer' ? 'Получен ' : 'Получение по времени обмена Steam ') +
        date(p.receivedAt)
      : '',
    p.unlockAt && !p.reversal
      ? p.unlockAt > now
        ? 'Заблокирован до ' + date(p.unlockAt)
        : p.state === 'locked'
          ? 'Срок защиты истёк. Жду свежую проверку передачи на площадке.'
          : 'Срок защиты до ' + date(p.unlockAt)
      : '',
    p.forecast?.days && ['buy', 'receiving', 'locked'].includes(p.state)
      ? duration(p.forecast) + '\nПри снижении цены ещё на 10% ' + money(p.forecast.stress)
      : '',
    p.marketExit ? 'Расчёт по рынку при выставлении или смене цены ' + money(p.marketExit) : '',
    p.state === 'settling'
      ? 'К зачислению ' + money(p.pendingCredit) + ' · в доступную сумму не включено.'
      : '',
    p.state === 'settling' && p.creditDue
      ? p.creditDue > now
        ? 'Проверка зачисления не раньше ' + date(p.creditDue)
        : 'Срок прошёл. Сверяю зачисление с балансом.'
      : '',
    p.state === 'closed' ? 'Зачисление подтверждено ' + date(p.closed) : '',
    reversal(p.reversal),
    open(p) && (p.state === 'settling' || p.reversal)
      ? 'Вложено ' +
        money(risk(p)) +
        (p.state === 'settling' && p.saleGross ? ' · цена продажи ' + money(p.saleGross) : '')
      : open(p)
        ? 'Занято ' +
          money(risk(p)) +
          ' · ориентир продажи ' +
          money(p.proposed || p.ask) +
          '\nОжидаемая разница ' +
          money(p.expected)
        : 'Зачисление ' + money(p.received) + ' · итог ' + money(p.result),
    'Списание ' + money(p.paid) + ' · предел покупки ' + money(p.cap),
    !p.unlockAt && !p.creditDue && !p.reversal && p.until > now ? 'Удержание до ' + date(p.until) : '',
    step,
    p.unknown ? 'Нет окончательного подтверждения. Повторный запрос заблокирован.' : '',
    p.message,
    p.actualFee != null ? 'Фактическая комиссия ' + money(p.actualFee) : '',
    p.state === 'receiving' && p.stage === 2 && !p.asset
      ? 'Жду связь с точным ID предмета и снятие ограничений. Чужие предметы исключены.'
      : '',
    ['held', 'listed', 'listing', 'repricing'].includes(p.state) && days >= c.stale
      ? 'Долго в позиции. Можно ждать, изменить допустимый убыток в лимитах или остановить торговлю и проверить лот на площадке.'
      : ''
  ]
    .filter(Boolean)
    .join('\n')
}
export function mobile({ api, j, worker, now, state }) {
  let draft = null,
    ticket = null
  function menu(note = '') {
    const c = j.config(),
      a = totals(j.all(), c, now())
    return show(
      [
        'Торгаш · ' + mode(c),
        c.changedFee ? 'Фактическая комиссия отличается. Укажите её заново в лимитах.' : '',
        note,
        api.ready
          ? 'Ключ настроен. Баланс проверяется на площадке.'
          : 'Ключ не подключён. Вводите его только на VPS.',
        'Открыто ' +
          a.live.length +
          ' · резерв ' +
          money(a.reserved) +
          ' · вложено ' +
          money(a.invested),
        'Ожидают сверки ' +
          a.live.filter((p) => p.unknown || p.pending).length +
          ' · выставлено или передаётся ' +
          a.live.filter((p) => p.listing).length,
        worker.status().note,
        'Стоп сохраняет существующие заявки. Проверка журнала продолжится без торговых действий.'
      ]
        .filter(Boolean)
        .join('\n'),
      [
        [btn('Баланс', 'money'), btn('Мои сделки', 'deals:0')],
        [btn('Итог', 'result'), btn('Лимиты', 'limits')],
        ...(c.mode === 'run'
          ? []
          : [[btn(c.mode === 'pause' ? 'Возобновить покупки' : 'Включить торговлю', 'check')]]),
        [btn('Пауза покупок', 'pause'), btn('Стоп торговли', 'stop')],
        [home]
      ]
    )
  }
  function settings(note = '') {
    const c = j.config()
    return show(
      [
        'Торговые лимиты • RUB',
        note,
        route(c),
        'Любое изменение останавливает торговлю до нового подтверждения. Укажите действующую комиссию именно для выбранного способа. Бот не снижает пороги автоматически.',
        c.allowLoss ? 'Разрешена продажа с ограниченным убытком.' : 'Продажа в убыток запрещена.'
      ]
        .filter(Boolean)
        .join('\n'),
      [
        [
          btn((c.route === 'STEAM' ? '✓ ' : '') + 'Steam', 'route:STEAM:' + c.revision),
          btn((c.route === 'ALFASKIN' ? '✓ ' : '') + 'Альфаскины', 'route:ALFASKIN:' + c.revision)
        ],
        ...limits(c).map((text, i) => [btn(text, 'edit:' + Object.keys(fields)[i] + ':' + c.revision)]),
        [btn(c.allowLoss ? 'Запретить убыток' : 'Разрешить убыток…', 'loss:' + c.revision)],
        back()
      ]
    )
  }
  async function screen(input, source) {
    if (source === 'message') {
      if (!draft || input.startsWith('/')) {
        draft = null
        return null
      }
      const d = draft
      draft = null
      need(now() < d.until, 'Время ввода вышло.')
      need(/^\d{1,9}([.,]\d{1,2})?$/.test(input.trim()), 'Нужно число. Нажмите параметр ещё раз.')
      const u = fields[d.key][1]
      const v = ['₽', '%'].includes(u)
        ? parseAmount(input.trim())
        : Number(input.trim().replace(',', '.'))
      j.settings({ [d.key]: v }, d.rev)
      return settings('Сохранено.')
    }
    draft = null
    if (!input.startsWith('t:')) return null
    const [, op, arg, version] = input.split(':')
    const c = j.config(),
      all = j.all()
    if (op === 'stop' || op === 'pause') {
      ticket = null
      j.stop(op === 'pause')
      const left = all
        .filter(open)
        .map(
          (p) =>
            p.lot.id +
            ' · ' +
            names[p.state] +
            (p.listing ? ' · продажа № ' + p.listing : '') +
            (p.pending ? ' · ожидает сверки' : '')
        )
      return menu(
        (op === 'stop'
          ? 'Новых торговых действий не будет. Уже отправленные запросы могут исполниться.'
          : 'Пауза покупок не отменяет отправленные запросы.') +
          '\n' +
          left.join('\n')
      )
    }
    if (op === 'limits') return settings()
    if (op === 'route') {
      j.settings({ route: arg }, Number(version))
      return settings()
    }
    if (op === 'loss') {
      if (c.allowLoss) {
        j.settings({ allowLoss: false }, Number(arg))
        return settings()
      }
      need(
        Number(arg) === c.revision && c.loss > 0 && c.loss <= c.daily,
        'Сначала задайте допустимый убыток и дневной предел.'
      )
      return show(
        'Разрешить изменение цены ниже безубыточности? Предел на продажу ' +
          money(c.loss) +
          ', в день ' +
          money(c.daily) +
          '.',
        [
          [btn('Разрешаю убыток до ' + money(c.loss), 'acceptLoss:' + c.revision)],
          [btn('Отмена', 'limits')]
        ]
      )
    }
    if (op === 'acceptLoss') {
      j.settings({ allowLoss: true }, Number(arg))
      return settings()
    }
    if (op === 'edit') {
      need(Object.hasOwn(fields, arg) && c.revision === Number(version), 'Эта кнопка устарела.')
      const [title, u, min, max] = fields[arg]
      draft = { key: arg, rev: c.revision, until: now() + 300000 }
      const k = ['₽', '%'].includes(u) ? 100 : 1
      return show(
        title +
          ' · введите число от ' +
          min / k +
          ' до ' +
          max / k +
          ' ' +
          u +
          '. Не отправляйте ключи в чат.',
        [[btn('Отмена', 'limits')]]
      )
    }
    if (op === 'money' || op === 'result') {
      let balance, error
      try {
        await worker.account(c)
        balance = await api.balance()
      } catch (e) {
        error = reason(e)
      }
      const a = totals(all, c, now(), balance?.cash)
      return show(
        [
          'Торгаш · ' + mode(c),
          error,
          'Свободно на площадке ' + money(balance?.cash) + ' · на удержании ' + money(balance?.hold),
          'Бюджет ' + money(c.budget) + ' · доступно боту ' + money(balance ? a.available : null),
          'Резерв покупок ' + money(a.reserved) + ' · вложено ' + money(a.invested),
          'Ожидает зачисления за продажи ' + money(a.pendingCredit),
          'Оценка открытых позиций ' + money(a.expected),
          'Итог закрытых по операциям с расходами ' + money(a.actual),
          'Потери сегодня ' + money(a.loss) + ' · риск выставленных ' + money(a.exposedLoss),
          'Сутки по Самаре. Выставление и удержание не входят в доход.'
        ]
          .filter(Boolean)
          .join('\n'),
        [[btn('Обновить', 'money'), btn('Мои сделки', 'deals:0')], back()]
      )
    }
    if (op === 'deals' || op === 'deal') {
      const page = Math.max(
        0,
        Math.min(Number(op === 'deal' ? version : arg) || 0, Math.floor((all.length - 1) / 5))
      )
      if (op === 'deal') {
        const p = j.find(arg)
        need(p, 'Позиция не найдена.')
        return show(position(p, c, now()), [
          [btn('Обновить', 'deal:' + arg + ':' + page), btn('К списку', 'deals:' + page)],
          back()
        ])
      }
      const sorted = all.sort((a, b) => Number(open(b)) - Number(open(a)))
      const list = sorted
        .slice(page * 5, page * 5 + 5)
        .map((p) => [
          btn(names[p.state] + ' · ' + p.lot.name.slice(0, 42), 'deal:' + p.custom + ':' + page)
        ])
      const nav = []
      if (page > 0) nav.push(btn('Назад', 'deals:' + (page - 1)))
      if (page * 5 + 5 < all.length) nav.push(btn('Дальше', 'deals:' + (page + 1)))
      return show('Мои сделки · ' + all.length + '\nСначала открытые позиции. Нажмите для сверки.', [
        ...list,
        ...(nav.length ? [nav] : []),
        back()
      ])
    }
    if (op === 'check') {
      ticket = null
      const info = await worker.preflight(c)
      need(c.mode !== 'run' && j.config().revision === c.revision, 'Режим изменился.')
      ticket = {
        id: randomBytes(12).toString('hex'),
        rev: c.revision,
        steam: info.steam,
        until: now() + 120000
      }
      return show(
        [
          'Подтвердите доступ к реальным деньгам.',
          'Steam ID ' + info.steam + ' · RUB · свободно ' + money(info.cash),
          ...limits(c),
          c.allowLoss ? 'Убыток разрешён в указанных пределах.' : 'Продажа в убыток запрещена.',
          route(c),
          'Подтверждаю, что приём и передача настроены, могу выполнить обязательные действия, комиссия верна. После включения подходящий лот будет куплен без дополнительного вопроса.'
        ].join('\n'),
        [[btn(yes, 'yes:' + ticket.id)], [btn('Отмена', 'cancel')]]
      )
    }
    if (op === 'yes') {
      const token = ticket
      ticket = null
      need(
        token && arg === token.id && token.rev === c.revision && now() <= token.until,
        'Подтверждение устарело.'
      )
      const x = await worker.preflight(c)
      need(token.steam === x.steam && now() <= token.until, 'Аккаунт изменился или время вышло.')
      j.activate(x.steam, token.rev)
      return menu('Автоторговля включена. Списание возможно при следующей проверке подходящего лота.')
    }
    ticket = null
    return menu()
  }
  function decorate(result) {
    if (!result?.reply_markup) return result
    const rows = result.reply_markup.inline_keyboard
    if (rows.flat().some((b) => b.callback_data?.startsWith('settings')))
      rows.push([btn('Автоторговля', 'menu')])
    const action = rows.flat().find((b) => b.callback_data?.startsWith('again:'))
    if (action) {
      const lot = state()?.lots.find((x) => x.id === action.callback_data.split(':')[1])
      if (lot) {
        const c = j.config()
        let text = '\n\nТорговля · ' + mode(c) + '\n' + route({ route: lot.source })
        if (!lot.offerAsset) text += '\nНет исходного ID предмета. Автопокупка запрещена.'
        if (lot.source !== c.route) text += '\nЭтот способ не включён.'
        if (c.fee == null || !c.budget || !c.perName || !c.perBuy) text += '\nУкажите комиссию и лимиты.'
        else
          try {
            const e = plan(lot, lot.series, lot.rival?.price, c, now(), state().f.sales)
            if (e.days) text += '\n' + duration(e)
            text +=
              '\nПредельная цена входа ' +
              money(e.max) +
              ' · продажа ' +
              money(e.gross) +
              '\nЧистая разница ' +
              money(e.diff) +
              ' (' +
              pct(e.roi) +
              ') · безубыточность ' +
              money(e.be) +
              '\nПри падении ещё на 10% ' +
              money(e.stress) +
              ' · комиссия ' +
              money(e.commission) +
              '\nПеред покупкой проверяются доступность и свободные средства.'
          } catch (e) {
            text += '\n' + reason(e)
          }
        result.text = (result.text + text).slice(0, 4000)
        rows.push([btn('Автоторговля', 'menu')])
      }
    }
    return result
  }
  return {
    async handle(text, source) {
      try {
        return await screen(text, source)
      } catch (e) {
        return menu(reason(e))
      }
    },
    decorate
  }
}
