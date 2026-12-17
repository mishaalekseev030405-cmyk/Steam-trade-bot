import { fields, scale, labels, classify, wallet, report, start } from '../core/rules.js'
import { current, top, filtered } from './state.js'
const number = (n) => n.toLocaleString('ru-RU', { maximumFractionDigits: 2 })
export const money = (n) => number(n / 100) + ' ₽'
const signed = (n) => (n > 0 ? '+' : '') + money(n)
const pct = (n) => number(n) + '%'
const clock = (t) => (t ? new Date(t + 14400000).toISOString().slice(11, 19) : 'Ещё не было')
const date = (t) =>
  t
    ? new Date(t + 14400000).toISOString().slice(5, 10).split('-').reverse().join('.') + ' • ' + clock(t)
    : 'Нет данных'
const nav = [
  ['find', 'Находки', 'radar'],
  ['watch', 'Мой список', 'star'],
  ['wallet', 'Кошелёк', 'wallet'],
  ['positions', 'Позиции', 'box'],
  ['history', 'История', 'history'],
  ['stats', 'Статистика', 'chart'],
  ['settings', 'Настройки', 'settings'],
  ['diagnostics', 'Диагностика', 'pulse'],
  ['help', 'Помощь', 'help']
]
const titles = Object.fromEntries(nav.map(([key, label]) => [key, label]))
const when = (q) => (q.tradableAt ? date(q.tradableAt) : 'Срок перепродажи неизвестен')
const fmt = (s, k) => number(s[k] / scale(k)) + ' ' + fields[k][1]
function summary(b) {
  const r = b.last
  if (!r) return 'Первая проверка ещё не запускалась'
  return (
    r.error ||
    (r.partial ? 'Частичная проверка' : 'Партия проверена') +
      ' • ' +
      r.names +
      ' назв. • ' +
      r.lots +
      ' лот. • находок ' +
      r.count
  )
}
export function screen(d, { busy, storage, backup, live, now }) {
  const b = current(d),
    s = b.settings,
    w = wallet(b),
    page = top(d),
    state = page.name,
    id = page.arg
  const demo = d.source === 'demo',
    running = !!d.job
  const buttons = [],
    sections = []
  let text = titles[state] || '',
    input = null,
    trade = null,
    sub = '',
    paging = ''
  const add = (action, label, group = 'actions', icon = '', detail = '', badge = '') =>
    buttons.push({ action, label, group, icon, detail, badge })
  const section = (title, rows = [], note = '', kind = 'normal') =>
    sections.push({ title, rows, note, kind })
  const form = (label, placeholder, decimal = false) => {
    input = { label, placeholder, decimal }
    add(
      'submit',
      state === 'search'
        ? 'Найти'
        : state === 'add'
          ? 'Добавить'
          : state === 'manual'
            ? 'Рассчитать'
            : 'Сохранить',
      'primary',
      'check'
    )
    add('cancel', 'Отменить')
  }
  function pages(items, cb, empty = 'Пока нет данных', size = 6) {
    if (!items.length) {
      section('', [], empty, 'empty')
      return
    }
    const max = Math.ceil(items.length / size),
      i = Math.min(page.page || 0, max - 1)
    items.slice(i * size, i * size + size).forEach((item, j) => cb(item, i * size + j))
    if (max > 1) {
      paging = i + 1 + ' / ' + max
      if (i) add('page:' + (i - 1), 'Ранее', 'pager', 'left')
      if (i + 1 < max) add('page:' + (i + 1), 'Далее', 'pager', 'right')
    }
  }
  if (state !== 'home') {
    add('back', 'Назад', 'back', 'left')
    add('home', 'Главная', 'back', 'home')
  }
  for (const [key, label, icon] of nav)
    add(
      'to:' + key,
      label,
      'nav',
      icon,
      '',
      key === 'find' ? String(filtered(b).length) : key === 'positions' ? String(b.positions.length) : ''
    )
  add('stop', 'Остановить всё', 'stop', 'stop')
  const rowsBudget = [
    ['Стартовый капитал', money(start)],
    ['Свободно', money(w.free)],
    ['Резервы', money(w.reserved)],
    ['Вложено', money(w.invested)]
  ]
  const scanButtons = () => {
    add(
      running ? 'pause' : 'start',
      running ? 'Пауза' : 'Запустить',
      'control',
      running ? 'pause' : 'play'
    )
    if (!busy) add('scan', 'Проверить сейчас', 'control', 'scan')
  }
  const metrics = (r) => [
    ['Проверено названий', r.names + ' из ' + (r.requested ?? 0)],
    ['Проверено лотов', r.lots],
    ['Прогресс списка', r.end ? r.end + ' из ' + r.total : '—'],
    ['Обновление снимка', date(r.updated)],
    ['Длительность', r.ms + ' мс']
  ]
  switch (state) {
    case 'home':
      text = 'Обзор'
      scanButtons()
      if (demo) {
        add('sample', 'Показать пример сделки', 'sample', 'spark')
        add('next', 'Следующий снимок', 'demo', 'next')
        add('fault', 'Имитировать сбой', 'demo', 'pulse')
        add('reset', 'Сбросить демо', 'demo', 'reset')
      }
      break
    case 'scan':
    case 'diagnostics': {
      const r = b.last
      text = state === 'scan' ? 'Результат проверки' : 'Диагностика'
      sub = summary(b)
      section(
        'Состояние',
        [
          ['Источник', demo ? 'Снимок ' + (b.frame + 1) + ' из 4' : 'Market.CSGO • RUB'],
          ['Успешное чтение', date(b.lastOK)],
          ['Очередь', busy ? 'Проверка идёт' : running ? 'Следующая в ' + clock(d.job.due) : 'Пауза'],
          ['Хранилище', storage],
          ['Курсор', b.cursor],
          ...(r ? metrics(r) : [])
        ],
        r?.partial ? 'Данные неполные. Итог относится только к проверенной части.' : ''
      )
      if (r?.reasons.length) section('Причины пропусков', r.reasons)
      if (!demo) {
        section(
          'Аналитика',
          [],
          'Максимум заявки по названию приведён для сравнения. Отбор идёт по конкретной разновидности и ID лота.'
        )
        for (const a of b.analytics)
          section(a.name, [
            ['Продажи за 7 дней', a.sales ?? '—'],
            ['Статистика', date(a.statsAt)],
            ['Макс. заявка', a.bid ? money(a.bid) : '—'],
            ['Время заявки', date(a.bidAt)],
            ['Лотов в части', a.count],
            ['Мин. цена лота', a.count ? money(a.lowest) : '—']
          ])
      }
      if (state === 'scan') add('to:find', 'Смотреть находки', 'primary', 'radar')
      if (backup && state === 'diagnostics') {
        add('backup', 'Создать резервную копию', 'actions', 'save')
        add('restore', 'Восстановить в отдельную базу', 'actions', 'reset')
        section(
          'Копии',
          [],
          'Последняя копия сохраняется в data/backup.json. Восстановление создаёт новую базу и проверяет её, рабочая база остаётся открытой.'
        )
      }
      break
    }
    case 'find': {
      sub = summary(b)
      const list = filtered(b)
      add(
        'sort:' + { profit: 'sales', sales: 'price', price: 'profit' }[b.sort],
        { profit: 'По прибыли', sales: 'По продажам', price: 'По цене' }[b.sort],
        'toolbar',
        'sort'
      )
      add(
        'filter:' + { all: 'case', case: 'skin', skin: 'all' }[b.filter],
        { all: 'Все типы', case: 'Кейсы', skin: 'Скины' }[b.filter],
        'toolbar',
        'filter'
      )
      pages(
        list,
        (q) =>
          add(
            'card:' + q.id,
            q.name,
            'list',
            classify(q.name) === 'case' ? 'box' : 'tag',
            money(q.price) + ' → ' + money(q.bid) + ' • ' + q.sales + ' прод.',
            signed(q.profit)
          ),
        b.last?.error || 'В этом списке пока нет карточек. Проверьте рынок или измените фильтр.'
      )
      if (b.hidden.length) add('hidden', 'Скрытые лоты • ' + b.hidden.length, 'actions', 'eye')
      if (!busy) add('scan', 'Проверить сейчас', 'actions', 'scan')
      break
    }
    case 'hidden':
      text = 'Скрытые лоты'
      pages(b.hidden, (x) => add('show:' + x, 'Вернуть лот № ' + x, 'list', 'eye'))
      break
    case 'card': {
      text = 'Карточка лота'
      const q = b.findings.find((x) => x.id === id)
      if (!q) {
        sub = 'Лот недоступен. Повторите поиск.'
        break
      }
      trade = {
        name: q.name,
        id: q.id,
        value: signed(q.profit),
        caption: 'Возможная прибыль',
        percent: '+' + pct(q.roi)
      }
      section(
        'Расчёт',
        [
          ['Цена покупки', money(q.price)],
          ['Заявка покупателя', money(q.bid)],
          ['Комиссия ≈ ' + pct(q.rate / 100), money(q.fee)],
          ['Расходы на покупку', money(q.buyCost)],
          ['Расходы на продажу', money(q.sellCost)],
          ['Чистая выручка', money(q.net)],
          ['Продажи за 7 дней', q.sales]
        ],
        'Проверено в ' +
          clock(q.checked) +
          ' по Самаре • ' +
          when(q) +
          '. Заявка может исчезнуть до перепродажи.'
      )
      section(
        'Почему выбран',
        [],
        'Прибыль от ' +
          money(s.profit) +
          ', доходность от ' +
          pct(s.roi / 100) +
          ', заявка / цена ' +
          number(q.bid / q.price) +
          ' при пороге ' +
          number(s.ratio / 100) +
          '. Продаж не меньше ' +
          s.sales +
          '.'
      )
      add('refresh:' + id, 'Перепроверить', 'actions', 'refresh')
      add('buy:' + id, 'Купить виртуально', 'primary', 'wallet')
      add('watch:' + id, 'Следить', 'pair', 'star')
      add(
        b.hidden.includes(id) ? 'show:' + id : 'hide:' + id,
        b.hidden.includes(id) ? 'Вернуть' : 'Скрыть',
        'pair',
        'eye'
      )
      break
    }
    case 'watch':
      sub =
        b.watch.length +
        ' названий • ' +
        (b.scope === 'watch' ? 'Поиск по списку' : 'Идёт поиск по каталогу')
      add('add', 'Добавить', 'toolbar', 'plus')
      add('search', 'Найти', 'toolbar', 'search')
      pages(
        b.watch,
        (x, i) => add('remove:' + i, x, 'list', 'trash', 'Удалить из списка'),
        'Список пока пуст'
      )
      break
    case 'add':
      text = 'Добавить предмет'
      sub = 'Введите точное market_hash_name вместе с износом. Для кейса достаточно названия.'
      form('Название', 'Prisma 2 Case')
      break
    case 'search':
      text = 'Поиск в каталоге'
      sub = 'До 100 совпадений по части названия.'
      form('Часть названия', 'Prisma')
      break
    case 'results':
      text = 'Совпадения'
      pages(
        page.items,
        (x, i) =>
          add(
            'pick:' + i,
            x,
            'list',
            'plus',
            b.watch.includes(x) ? 'Уже в списке' : 'Добавить в список'
          ),
        'Совпадений нет'
      )
      break
    case 'wallet':
      section(
        'Виртуальные средства',
        [
          ...rowsBudget,
          ['Лимит вложений', money(s.limit)],
          ['Доступно для вложений', money(w.available)],
          ['Мест занято', w.used + ' из ' + s.slots]
        ],
        'Повышение лимита не меняет баланс. Открытые позиции сохраняются при снижении лимита.'
      )
      add('edit:limit', 'Изменить лимит', 'primary', 'settings')
      break
    case 'positions':
      sub = 'Открыто ' + b.positions.length + ' из ' + s.slots + ' • вложено ' + money(w.invested)
      pages(
        b.positions,
        (p) =>
          add(
            'position:' + p.id,
            p.name,
            'list',
            'box',
            '№ ' + p.id + ' • ' + date(p.opened),
            money(p.cost)
          ),
        'Открытых позиций пока нет'
      )
      break
    case 'position': {
      const p = b.positions.find((x) => x.id === id)
      text = 'Открытая позиция'
      if (!p) break
      section(
        p.name,
        [
          ['Номер лота', id],
          ['Потрачено', money(p.cost)],
          ['Заявка при входе', money(p.bid)],
          ['Дата покупки', date(p.opened)]
        ],
        when(p) + '. Перед продажей проверим текущую заявку.'
      )
      add('sell:' + id, 'Продать виртуально', 'primary', 'wallet')
      if (demo) add('manual:' + id, 'Ввести учебную цену', 'actions', 'edit')
      add('back', 'Оставить открытой', 'actions', 'box')
      break
    }
    case 'manual':
      text = 'Учебная продажа'
      sub = 'Только демо • от 0,01 до 1 000 000 ₽ до комиссии.'
      form('Ручная цена', '250,00', true)
      break
    case 'confirm': {
      const q = b.pending
      text = 'Подтверждение'
      if (!q) break
      const buy = q.kind === 'buy'
      sub =
        (buy
          ? 'Виртуальная покупка'
          : q.manual
            ? 'Продажа • ручная учебная цена'
            : 'Виртуальная продажа') + ' • 30 секунд'
      section(
        q.name,
        [
          ['Лот №', q.id],
          ['Цена', money(buy ? q.price : q.bid)],
          ...(buy
            ? [['Зарезервировано', money(q.cost)]]
            : [
                ['Комиссия', money(q.fee)],
                ['Получите', money(q.net)],
                ['Итог', signed(q.profit)]
              ]),
          ['Остаток после операции', money(buy ? w.free : b.cash + q.net)]
        ],
        'Подтверждение до ' + clock(q.until) + ' по Самаре.'
      )
      if (!q.executing)
        add('confirm', buy ? 'Подтвердить покупку' : 'Подтвердить продажу', 'primary', 'check')
      add('cancel', 'Отменить')
      break
    }
    case 'receipt': {
      const q = b.history.findLast((x) => x.type === 'sell')
      text = 'Позиция закрыта'
      trade = {
        name: q.name,
        id: q.id,
        value: signed(q.profit),
        caption: 'Результат сделки',
        percent: pct((q.profit / q.cost) * 100),
        negative: q.profit < 0
      }
      section(
        q.note,
        [
          ['Потрачено', money(q.cost)],
          ['Цена продажи', money(q.bid)],
          ['Комиссия', money(q.fee)],
          ['Получено', money(q.net)],
          ['Свободно', money(w.free)]
        ],
        'Виртуальная сделка • ' + date(q.time)
      )
      add('to:stats', 'Посмотреть отчёт', 'primary', 'chart')
      break
    }
    case 'history':
      pages([...b.history].reverse(), (x) =>
        section(
          labels[x.type] + ' • ' + date(x.time),
          [
            ...(x.name ? [['Предмет', x.name]] : []),
            ...(x.cost != null ? [['Расход', money(x.cost)]] : []),
            ...(x.type === 'sell'
              ? [
                  ['Выручка', money(x.net)],
                  ['Итог', signed(x.profit)]
                ]
              : [])
          ],
          x.note
        )
      )
      add('csv', 'Скачать CSV', 'actions', 'save')
      break
    case 'stats': {
      const a = report(b, now, b.period)
      for (const [n, label] of [
        [1, 'Сегодня'],
        [7, '7 дней'],
        [30, '30 дней'],
        [0, 'Всё время']
      ])
        add('period:' + n, label, b.period === n ? 'selected' : 'period')
      if (a.closed)
        trade = {
          name: 'Закрыто сделок • ' + a.closed,
          value: signed(a.profit),
          caption: 'Итог виртуальных сделок',
          percent: pct(a.average) + ' в среднем',
          negative: a.profit < 0
        }
      section(
        'За период',
        [
          ['Проверки', a.scans],
          ['Находки', a.found],
          ['Закрытые сделки', a.closed],
          ['Прибыльные / убыточные', a.wins + ' / ' + a.losses],
          ['Комиссия', money(a.fee)],
          ['Средняя доходность', a.closed ? pct(a.average) : '—']
        ],
        a.closed ? 'Открытые позиции в итог не входят.' : 'Пока нет данных'
      )
      section('Сейчас', rowsBudget)
      break
    }
    case 'settings':
      sub = 'Текущие параметры • версия ' + b.version
      if (live)
        add(
          'source',
          demo ? 'Перейти на Market.CSGO' : 'Вернуться в демо',
          'list',
          'globe',
          demo ? 'Публичные данные • только чтение' : 'Вымышленные цены'
        )
      else sub += ' • автономное демо без сети'
      add(
        'scope',
        'Область поиска',
        'list',
        'search',
        b.scope === 'watch' ? 'Мой список' : 'Весь каталог по частям'
      )
      add(
        b.auto ? 'disable' : 'auto',
        b.auto ? 'Выключить автопокупку' : 'Включить автопокупку',
        'list',
        'bolt',
        'Только виртуальные средства'
      )
      for (const [k, [label]] of Object.entries(fields))
        add('edit:' + k, label, 'list', 'edit', '', fmt(s, k))
      break
    case 'edit': {
      const [label, unit, lo, hi] = fields[id]
      text = label
      sub = 'Сейчас ' + fmt(s, id) + ' • допустимо от ' + number(lo) + ' до ' + number(hi) + ' ' + unit
      form('Новое значение', String(s[id] / scale(id)), true)
      break
    }
    case 'auto':
      text = 'Автопокупка'
      sub =
        'Будут использоваться только виртуальные деньги. При запущенном поиске лучшие лоты будут куплены после повторной проверки.'
      add('enable', 'Включить', 'primary', 'bolt')
      add('cancel', 'Отменить')
      break
    case 'reset':
      text = 'Сбросить демо?'
      sub = 'Учебные позиции, история и настройки демо будут удалены. Данные Market.CSGO сохранятся.'
      add('clear', 'Да, сбросить демо', 'primary', 'reset')
      add('cancel', 'Отменить')
      break
    case 'help':
      section(
        'Первая сделка',
        [],
        'Откройте пример на главной, купите виртуально и подтвердите. Откройте позицию, продайте и посмотрите отчёт. Для повтора сбросьте демо.'
      )
      section(
        'Как работает поиск',
        [],
        '«Проверить сейчас» запускает одну партию даже на паузе. «Запустить» включает расписание. Автопокупка включается отдельно. При закрытии процесса планировщик остановится.'
      )
      section(
        'Что означают цифры',
        [],
        'Прибыль — заявка за вычетом комиссии, расходов и цены покупки. Доходность — доля прибыли от расхода. В итог входят только закрытые сделки. Цены и доступность заявки могут измениться.'
      )
      section(
        'Время и данные',
        [],
        'Самара • UTC+4. Демо и рынок разделены. Находки сохраняют расчёт последней проверки. Для обновления откройте карточку. Telegram не подключён.'
      )
      break
  }
  const feed = b.feed
    .slice(0, 30)
    .map((x) => ({ ...x, stamp: date(x.time), value: signed(x.profit), priceText: money(x.price) }))
  for (const x of feed) {
    if (
      ['home', 'find', 'scan'].includes(state) &&
      !b.hidden.includes(x.id) &&
      b.findings.some((q) => q.id === x.id && q.price === x.price)
    ) {
      x.action = 'open:' + x.id
      add(x.action, x.name, 'event')
    }
  }
  return {
    rev: d.rev,
    state,
    text,
    sub,
    buttons,
    sections,
    input,
    trade,
    paging,
    tasks: d.job ? [d.job] : [],
    mode: demo ? 'ДЕМО • вымышленные цены' : 'Market.CSGO • только чтение',
    demo,
    frame: b.frame + 1,
    overview: {
      running,
      busy,
      interval: s.interval,
      scope: b.scope === 'watch' ? 'Мой список' : 'Каталог',
      balance: money(w.free),
      invested: money(w.invested),
      positions: b.positions.length + ' / ' + s.slots,
      auto: b.auto,
      last: date(b.lastOK),
      summary: summary(b),
      source: demo ? 'Демо • снимок ' + (b.frame + 1) + '/4' : 'Market.CSGO',
      total: b.watch.length
    },
    feed
  }
}
