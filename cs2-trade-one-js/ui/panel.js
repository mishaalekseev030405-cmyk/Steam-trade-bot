// SVG строятся исключительно по локальному словарю. Данные попадают в textContent.
const paths = {
  home: 'M3 10 12 3l9 7v10H3z M9 20v-7h6v7',
  radar: 'M21 12a9 9 0 1 1-9-9 M17 12a5 5 0 1 1-5-5 M12 12 21 3 M11 12h2',
  star: 'm12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.3-5.5-3-5.5 3 1-6.3L3 9.6l6.2-.9z',
  wallet: 'M20 8V5H6a3 3 0 0 0-3 3v10a2 2 0 0 0 2 2h16V8H5m16 4h-6v4h6',
  box: 'm12 2 9 5v10l-9 5-9-5V7z M3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5',
  history: 'M3 5v5h5m-5 0a9 9 0 1 1 1.5 7M12 7v5l3 2',
  chart: 'M3 19V9m6 10V4m6 15v-7m6 7V7',
  settings: 'M3 6h4m4 0h10M3 12h11m4 0h3M3 18h5m4 0h9M7 4h4v4H7zm7 6h4v4h-4zm-6 6h4v4H8z',
  pulse: 'M2 12h5l3-9 4 18 3-9h5',
  help: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9 9a3 3 0 1 1 4 3l-1 1v1m0 3h.01',
  play: 'M6 4v16l13-8z',
  pause: 'M8 5v14m8-14v14',
  stop: 'M5 5h14v14H5z',
  check: 'm4 12 5 5L20 6',
  scan: 'M3 8V4h5m8 0h5v4m0 8v4h-5m-8 0H3v-4m0-4h18',
  spark: 'm10 4 2.5 6L19 13l-6.5 2.5L10 22l-2.5-6.5L1 13l6.5-3zM19 2v6m-3-3h6',
  next: 'm5 5 10 7L5 19zM19 5v14',
  reset: 'M4 5v6h6M4 11a8 8 0 1 1 2 7',
  refresh: 'M3 5v6h6M3 11a9 9 0 0 1 16-5m2 13v-6h-6m6 0a9 9 0 0 1-16 5',
  left: 'm14 5-7 7 7 7',
  right: 'm10 5 7 7-7 7',
  save: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  sort: 'M8 3v18m-4-4 4 4 4-4m4 4V3m-4 4 4-4 4 4',
  filter: 'M3 5h18l-7 8v6l-4 2v-8z',
  eye: 'M2 12Q12 -3 22 12 12 27 2 12zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  tag: 'M3 4h9l9 9-8 8-10-10zM8 8h.1',
  trash: 'M3 6h18M9 6V3h6v3m-9 1 1 14h10l1-14m-8 3v7m4-7v7',
  globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M3 12h18M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18',
  plus: 'M12 4v16M4 12h16',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  edit: 'M4 16 17 3l4 4L8 20l-5 1zM14 6l4 4',
  bolt: 'M14 2 4 14h7l-1 8 10-12h-7z',
  bell: 'M5 10a7 7 0 0 1 14 0v4l2 3H3l2-3zm5 10q2 2 4 0',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6v6l4 2',
  menu: 'M3 5h18M3 12h18M3 19h18',
  cross: 'm5 5 14 14m0-14L5 19',
  arrow: 'M3 12h17m-6-6 6 6-6 6'
}
function el(tag, cls = '', ...kids) {
  const node = document.createElement(tag)
  node.className = cls
  for (const child of kids.flat()) if (child != null && child !== false) node.append(child)
  return node
}
const div = (cls, ...kids) => el('div', cls, ...kids)
const span = (cls, ...kids) => el('span', cls, ...kids)
const title = (name, txt) => el('h2', '', icon(name), txt)
function icon(name) {
  if (!Object.hasOwn(paths, name)) return null
  const i = span('icon')
  i.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="' + paths[name] + '"/></svg>'
  return i
}
function tool(name, label, fn) {
  const btn = el('button', 'tool', icon(name))
  btn.ariaLabel = label
  btn.onclick = fn
  return btn
}
export function startPanel({ read, act, offline = false }) {
  const root = document.querySelector('#panel')
  let last,
    waiting = false
  function render(v, keep = false) {
    const y = window.scrollY
    const savedInput = root.querySelector('input')?.value
    const home = v.state === 'home',
      o = v.overview
    const menu = div('menu')
    const feed = div('feed')
    const jump = (n) => n.scrollIntoView({ block: 'start', behavior: 'smooth' })
    const header = el(
      'header',
      '',
      div(
        'topbar',
        div(
          'brand',
          span('logo'),
          span('wordmark', 'TRADE ', span('accent', 'ONE')),
          span('game', 'CS2')
        ),
        div('mode', span('dot'), v.mode),
        div(
          'tools',
          tool('bell', 'Уведомления', () => jump(feed)),
          tool('menu', 'Меню', () => jump(menu))
        )
      )
    )
    const main = el('main', '')
    const button = (b) => {
      const btn = el(
        'button',
        b.group + (b.action === 'to:' + v.state ? ' active' : ''),
        icon(b.icon),
        span('label', b.label, b.detail ? el('small', '', b.detail) : null),
        b.badge ? span('badge', b.badge) : null,
        ['list', 'sample'].includes(b.group) && !b.badge ? icon('right') : null
      )
      btn.dataset.action = b.action
      btn.onclick = () => send(b.action)
      return btn
    }
    const group = (...groups) => v.buttons.filter((b) => groups.includes(b.group)).map(button)
    const wrap = (cls, ...names) => {
      const nodes = group(...names)
      if (nodes.length) main.append(div(cls, nodes))
    }
    const status = span(
      'status' + (o.running || o.busy ? ' running' : ''),
      span('dot'),
      o.busy ? 'Проверка' : o.running ? 'Активен' : 'На паузе'
    )
    if (!home) wrap('backrow', 'back')
    main.append(
      div(
        'heading',
        el('h1', '', v.text),
        home ? span('timezone', icon('clock'), 'Самара • UTC+4') : null
      )
    )
    if (v.notice) main.append(div('notice', v.notice))
    if (v.sub) main.append(div('sub', v.sub))
    if (home) {
      const art = document.querySelector('#crate').content.cloneNode(true)
      main.append(
        div(
          'balance',
          art,
          div('caption', icon('wallet'), 'Свободный бюджет'),
          div('amount', o.balance),
          div(
            'funds',
            div('', el('small', '', 'Вложено'), el('strong', '', o.invested)),
            div('', el('small', '', 'Позиции'), el('strong', '', o.positions))
          )
        )
      )
      main.append(
        div(
          'scanner card',
          div('row', title('radar', 'Сканер рынка'), status),
          div(
            'rows',
            row('Источник цен', o.source),
            row('Поиск', o.scope + ' • ' + o.interval + ' мин'),
            row('Последний скан', o.last)
          ),
          o.auto ? div('hint', 'Виртуальная автопокупка включена') : null,
          div('controls', group('control'))
        )
      )
      if (v.demo)
        main.append(
          div(
            'practice card',
            div('row', title('spark', 'Демо-сценарии'), span('count', '0' + v.frame + ' / 04')),
            ...group('sample'),
            div('examples', group('demo'))
          )
        )
      else
        main.append(
          div(
            'card',
            title('globe', 'Публичное чтение'),
            el(
              'p',
              '',
              'Без авторизации • только виртуальные сделки. Крупные выгрузки могут занять время. Подробности и охват доступны в диагностике.'
            )
          )
        )
    } else {
      wrap('periods', 'period', 'selected')
      if (v.trade) {
        const q = v.trade
        main.append(
          div(
            'trade card' + (q.negative ? ' loss' : ''),
            q.id ? span('lot', 'ЛОТ № ' + q.id) : null,
            el('h2', '', q.name),
            el('small', '', q.caption),
            div('result', el('strong', '', q.value), span('roi', q.percent))
          )
        )
      }
      if (v.input) {
        const field = el('input')
        field.placeholder = v.input.placeholder
        field.maxLength = 200
        field.autocomplete = 'off'
        if (v.input.decimal) field.inputMode = 'decimal'
        if (keep && savedInput != null) field.value = savedInput
        field.onkeydown = (e) => {
          if (e.key === 'Enter') send('submit')
        }
        main.append(el('label', 'card', v.input.label, field))
      }
      wrap('toolbar', 'toolbar')
      for (const s of v.sections) {
        main.append(
          div(
            'card section ' + s.kind,
            s.title ? el('h2', '', s.title) : null,
            s.rows.length
              ? div(
                  'rows',
                  s.rows.map((r) => row(...r))
                )
              : null,
            s.note ? el('p', '', s.note) : null
          )
        )
      }
      wrap('listing', 'list')
      if (v.paging) main.append(div('paging', span('muted', v.paging), group('pager')))
      wrap('actionbox', 'primary', 'actions')
      wrap('pairbox', 'pair')
    }
    menu.append(
      div(
        'row',
        title('menu', 'Меню'),
        tool('left', 'К началу', () => jump(header))
      ),
      div('navgrid', group('nav')),
      ...group('stop')
    )
    feed.append(div('row', title('bell', 'Уведомления'), span('count', String(v.feed.length))))
    if (!v.feed.length)
      feed.append(
        div(
          'emptyfeed',
          div('target', icon('radar')),
          el('strong', '', 'Здесь будут находки'),
          el('p', '', 'Запустите проверку, чтобы увидеть подходящие лоты.')
        )
      )
    else {
      const events = div('events')
      for (const f of v.feed) {
        const item = el(
          f.action ? 'button' : 'div',
          'event',
          div('row', el('small', '', f.stamp), span('value', f.value)),
          el('strong', '', f.name),
          el('small', '', '№ ' + f.id + ' • ' + f.priceText)
        )
        if (f.action) {
          item.dataset.action = f.action
          item.onclick = () => send(f.action)
        }
        events.append(item)
      }
      feed.append(events)
    }
    const aside = el(
      'aside',
      '',
      feed,
      div(
        'information',
        icon('box'),
        span(
          '',
          offline
            ? 'Автономный просмотр. Данные хранятся до перезагрузки.'
            : 'Локальная панель. Данные сохраняются на этом устройстве.'
        )
      )
    )
    const layout = div('layout', main, menu, aside)
    root.replaceChildren(
      header,
      layout,
      el('footer', '', 'CS2 TRADE ONE  /  1.0', span('', 'Только виртуальные сделки'))
    )
    root.dataset.screen = v.state
    root.dataset.rev = v.rev
    last = v
    window.scrollTo(0, keep ? y : 0)
  }
  function row(k, v) {
    return div('row', span('muted', k), el('strong', '', String(v)))
  }
  function failure() {
    root.prepend(
      div('notice', 'Не удалось получить ответ панели. Проверьте запуск npm start и обновите страницу.')
    )
  }
  async function send(type) {
    if (waiting && type !== 'stop') return
    const id = crypto.randomUUID(),
      prev = last,
      interrupt = !!waiting
    waiting = id
    root.setAttribute('aria-busy', 'true')
    const value = root.querySelector('input')?.value
    try {
      // Пока кнопка скана ждёт ответа, сервер уже принял событие и обновил версию.
      const current = interrupt ? await read() : prev
      if (current.demo !== prev.demo) {
        render(current)
        return
      }
      const v = await act({ type, id, args: { value, rev: current.rev } })
      if (id !== waiting) return
      if (v.file) {
        const url = URL.createObjectURL(new Blob([v.file.text], { type: 'text/csv;charset=utf-8' }))
        const a = el('a')
        a.href = url
        a.download = v.file.name
        a.click()
        setTimeout(() => URL.revokeObjectURL(url), 2000)
      }
      render(v, v.state === prev.state && !v.notice && !type.startsWith('page:'))
    } catch {
      failure()
    } finally {
      if (waiting === id) {
        root.removeAttribute('aria-busy')
        waiting = false
      }
    }
  }
  async function refresh() {
    if (waiting) return
    const before = last
    try {
      const v = await read()
      if (
        !waiting &&
        last === before &&
        (!last || v.rev !== last.rev || v.overview.busy !== last.overview.busy)
      )
        render(v, v.state === last?.state)
    } catch {
      if (!last && !root.firstChild) failure()
    }
  }
  refresh()
  setInterval(refresh, 2000)
}
