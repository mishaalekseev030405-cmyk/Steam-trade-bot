import { request } from 'node:https'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { parseAmount, classify, wearMatches } from '../tgcloud/lib/rules.js'
import { summarizeHistory } from '../tgcloud/lib/estimate.js'
import { Blocked, need, positive } from './strategy.mjs'

export function credentials(name = 'market') {
  const dir = process.env.CREDENTIALS_DIRECTORY
  if (!dir) return ''
  try {
    const key = readFileSync(join(dir, name), 'utf8').trim()
    return /^[\w.-]{16,160}$/.test(key) ? key : ''
  } catch {
    return ''
  }
}
// Общий интервал для сканера и приватных методов. Никаких автоматических повторов записи.
export function pacer(ms = 300) {
  let last = 0,
    tail = Promise.resolve(),
    blocked = 0
  const tick = () => {
    tail = tail.then(async () => {
      await wait(Math.max(0, last + ms - Date.now()))
      last = Date.now()
    })
    return tail.then(() => {
      need(Date.now() >= blocked, 'Ограничение частоты Market.CSGO. Ожидаю разрешённое время.')
    })
  }
  tick.hold = (seconds) => {
    blocked = Math.max(blocked, Date.now() + seconds * 1000)
  }
  return tick
}
export function delay(header) {
  const seconds = /^\d+$/.test(header || '')
    ? Number(header)
    : Math.ceil((Date.parse(header) - Date.now()) / 1000)
  return positive(seconds) ? seconds : 300
}
export const id = (v) => {
  need(
    (typeof v === 'string' || Number.isSafeInteger(v)) && /^[1-9]\d{0,23}$/.test(String(v)),
    'Не удалось подтвердить ID.'
  )
  return String(v)
}
const minor = (x) => {
  need(
    (typeof x === 'string' || Number.isSafeInteger(x)) &&
      /^\d+$/.test(String(x)) &&
      positive(Number(x)) &&
      Number(x) < 1e11
  )
  return Number(x)
}
export function rub(x) {
  try {
    return parseAmount(x)
  } catch {
    throw new Blocked('Некорректная сумма RUB.')
  }
}
export const same = (x, l) =>
  x?.market_hash_name === l.name &&
  String(x.classid ?? x.class) + '_' + String(x.instanceid ?? x.instance) === l.key &&
  (!x.currency || x.currency === 'RUB') &&
  (!x.source || x.source === l.source) &&
  (x.app == null || Number(x.app) === 730)
function exact(rows) {
  need(rows.length === 1, 'Лот исчез или ID неоднозначен.')
  return rows[0]
}
const methods = new Set([
  'get-my-steam-id',
  'get-money',
  'test',
  'items',
  'my-inventory',
  'inventory-status',
  'alfaskin-inventory',
  'alfaskin-trades',
  'get-buy-info-by-custom-id',
  'operation-history',
  'search-item-by-hash-name-specific'
])
const writes = new Set(['buy', 'add-to-sale', 'alfaskin-mass-add-to-sale', 'set-price'])
// Отдельный запрос без пула соединений, редиректов и повторной отправки при разрыве.
// Исключения транспорта и текст ошибок API не уходят в журнал или чат.
function transport({ method, params, key, body, publicPath }) {
  return new Promise((resolve, reject) => {
    const path = '/api/v2/' + (publicPath || method + '?' + new URLSearchParams({ ...params, key }))
    const json = body && JSON.stringify(body)
    const req = request(
      {
        hostname: 'market.csgo.com',
        path,
        agent: false,
        method: json ? 'POST' : 'GET',
        signal: AbortSignal.timeout(14000),
        headers: json
          ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(json) }
          : {}
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.destroy()
          resolve({ status: res.statusCode, retry: res.headers['retry-after'] })
          return
        }
        const chunks = []
        let size = 0
        res.on('error', reject)
        res.on('data', (x) => {
          size += x.length
          if (size > 16000000) res.destroy(Error())
          else chunks.push(x)
        })
        res.on('end', () => {
          try {
            resolve({ status: 200, data: JSON.parse(Buffer.concat(chunks).toString()) })
          } catch {
            reject(Error())
          }
        })
      }
    )
    req.on('error', reject)
    req.end(json || undefined)
  })
}
// Отдельный транспорт только для чтения квитанций личного Steam.
// Адрес и метод неизменны. Ключи двух площадок никогда не пересекаются.
async function steamTransport(key, input, method = 'GetTradeHistory') {
  need(['GetTradeHistory', 'GetTradeOffer'].includes(method))
  const params = new URLSearchParams({ key, input_json: JSON.stringify(input) })
  const r = await fetch('https://api.steampowered.com/IEconService/' + method + '/v1/?' + params, {
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    cache: 'no-store'
  })
  if (!r.ok || Number(r.headers.get('content-length')) > 8000000) {
    await r.body?.cancel()
    throw Error()
  }
  const chunks = []
  let size = 0
  for await (const x of r.body) {
    size += x.length
    if (size > 8000000) throw Error()
    chunks.push(x)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}
export function market({
  key,
  steamKey = '',
  readSteam = steamTransport,
  pace = pacer(),
  send = transport,
  now = Date.now
}) {
  async function historyPage(cursor = {}) {
    need(
      /^[a-f0-9]{32}$/i.test(steamKey) && key !== steamKey,
      'Для точной сверки нужен личный ключ Steam Web API на VPS. Введите его только в терминале командой steam-key.'
    )
    await pace()
    try {
      const { response: r } = await readSteam(steamKey, {
        max_trades: 100,
        start_after_time: 0,
        start_after_tradeid: '0',
        navigating_back: false,
        get_descriptions: false,
        language: 'english',
        include_failed: false,
        include_total: true,
        ...cursor
      })
      if (!r || (!Array.isArray(r.trades) && r.total_trades !== 0) || (r.more && !r.trades?.length))
        throw Error()
      return { rows: r.trades || [], more: r.more === true }
    } catch {
      throw new Blocked(
        'Steam не подтвердил доступ к истории обменов. Проверьте ключ и доступность API.'
      )
    }
  }
  const call = async (method, params = {}, before, body, publicPath) => {
    need(key, 'Ключ Market.CSGO не подключён. Введите его только в терминале VPS.')
    need(
      publicPath
        ? /^full-history\/(all|[1-9]\d{0,14})\.json$/.test(publicPath)
        : (before ? writes : methods).has(method)
    )
    await pace()
    if (before) before()
    let r
    try {
      r = await send({ method, params, key: publicPath ? undefined : key, body, publicPath })
    } catch {
      throw new Blocked('Нет подтверждения от Market.CSGO. Проверьте связь и журнал.')
    }
    if (r.status === 429 || r.retry) {
      pace.hold?.(delay(r.retry))
      throw new Blocked('Market.CSGO ограничил частоту запросов.')
    }
    need(
      r.status === 200 && r.data && typeof r.data === 'object',
      'Нет ответа Market.CSGO. Проверьте доступ API.'
    )
    if (!publicPath && !before)
      need(r.data.success === true, 'Market.CSGO не подтвердил доступ к методу ' + method + '.')
    return r.data
  }
  const list = (a) => {
    need(Array.isArray(a))
    return a
  }
  const pages = async (method, field, params = {}) => {
    const rows = []
    let after
    for (let n = 0; n < 12; n++) {
      const r = await call(method, { first: 100, ...(after ? { after } : {}), ...params })
      rows.push(...list(r[field]))
      if (r.pageInfo?.hasNextPage === false) return rows
      need(
        r.pageInfo?.hasNextPage === true &&
          typeof r.pageInfo.endCursor === 'string' &&
          r.pageInfo.endCursor &&
          r.pageInfo.endCursor !== after
      )
      after = r.pageInfo.endCursor
    }
    throw new Blocked('Инвентарь получен не полностью. Сделки приостановлены.')
  }
  async function steamReceipt(p, reversal = false, sale = false) {
    const source = id(sale ? p.asset : p.lot.offerAsset)
    const earliest = (sale ? (p.listRequestedAt ?? p.created) : p.created) - 120000
    let cursor = {}
    for (let page = 0; page < 10; page++) {
      const { rows, more } = await historyPage({ ...cursor, include_failed: reversal })
      const found = []
      for (const t of rows) {
        const time = Number(t.time_init) * 1000
        if (!positive(time) || time < earliest || time > now() + 60000) continue
        if (!sale && p.steamTrade && String(t.tradeid) !== p.steamTrade) continue
        for (const a of (sale ? t.assets_given : t.assets_received) || []) {
          if (String(a.assetid) !== source || String(a.appid) !== '730' || String(a.contextid) !== '2')
            continue
          need(
            String(a.amount) === '1' &&
              String(a.classid) + '_' + String(a.instanceid) === p.lot.key &&
              !(sale ? t.assets_received : t.assets_given)?.length,
            'Квитанция не соответствует предмету.'
          )
          const trade = id(t.tradeid)
          if (reversal) {
            if (!a.rollback_new_assetid || String(a.rollback_new_assetid) === '0') continue
            if (a.rollback_new_contextid != null) need(String(a.rollback_new_contextid) === '2')
            const asset = id(a.rollback_new_assetid)
            need(asset !== source)
            found.push({ trade, asset, time })
          } else {
            need(
              Number(t.status) === 3 &&
                (!a.rollback_new_assetid || String(a.rollback_new_assetid) === '0') &&
                String(a.new_contextid) === '2',
              'Не подтверждён окончательный обмен Steam.'
            )
            const asset = id(a.new_assetid)
            need(asset !== source, 'Steam не сообщил новый ID.')
            found.push({ asset, trade, time })
          }
        }
      }
      if (found.length) return exact(found)
      const last = rows.at(-1)
      if (!more || !last || Number(last.time_init) * 1000 < earliest) return null
      need(positive(Number(last.time_init)) && cursor.start_after_tradeid !== String(last.tradeid))
      cursor = { start_after_time: Number(last.time_init), start_after_tradeid: id(last.tradeid) }
    }
    throw new Blocked('История обменов Steam неполна. Продажа заблокирована.')
  }
  return {
    ready: !!key,
    steamReady: /^[a-f0-9]{32}$/i.test(steamKey) && key !== steamKey,
    async steamProof(p) {
      const r = await steamReceipt(p)
      if (!r) return null
      // time_init относится к обмену. Если Market успел показать номер оффера,
      // читаем также время перехода оффера в состояние Accepted по тому же tradeid.
      if (p.steamOffer && !p.steamTrade) {
        await pace()
        let offer
        try {
          const result = await readSteam(
            steamKey,
            { tradeofferid: id(p.steamOffer), language: 'english' },
            'GetTradeOffer'
          )
          offer = result?.response?.offer
        } catch {
          throw new Blocked('Не удалось сверить принятие обмена Steam.')
        }
        if (offer) {
          const at = Number(offer.time_updated) * 1000
          need(
            String(offer.tradeofferid) === p.steamOffer &&
              String(offer.tradeid) === r.trade &&
              Number(offer.trade_offer_state) === 3 &&
              positive(at) &&
              at >= p.created - 120000 &&
              at <= now() + 60000,
            'Не совпадают оффер и квитанция Steam.'
          )
          r.acceptedAt = at
        }
      }
      return r
    },
    async reversal(p, sale) {
      return steamReceipt(p, true, sale)
    },
    async identity() {
      return id((await call('get-my-steam-id')).steamid64)
    },
    async balance() {
      const r = await call('get-money')
      need(r.currency === 'RUB', 'Для торговли нужен счёт в RUB.')
      return { cash: rub(r.money), hold: rub(r.money_settlement) }
    },
    async own() {
      return list((await call('items')).items)
    },
    async operations(start, end) {
      return list(
        (
          await call('operation-history', {
            date: Math.max(1, Math.floor(start / 1000) - 120),
            date_end: Math.floor(end / 1000)
          })
        ).data
      )
    },
    async info(custom) {
      return (await call('get-buy-info-by-custom-id', { custom_id: custom })).data
    },
    async alpha(type) {
      return pages('alfaskin-trades', 'offers', { type, stage: 'NEW,CREATED,SUCCESS' })
    },
    async inventoryFresh(refreshedAfter) {
      const s = await call('inventory-status')
      const age = now() - Number(s.last_time_success_update) * 1000
      need(
        s.is_updating === false &&
          age >= 0 &&
          age < 3600000 &&
          Number(s.last_time_success_update) * 1000 >= refreshedAfter,
        'Обновите инвентарь в MarketApp. Нужен свежий снимок после разблокировки.'
      )
    },
    async inventory(route) {
      if (route === 'ALFASKIN') return pages('alfaskin-inventory', 'items')
      need(route === 'STEAM')
      return list((await call('my-inventory', { lang: 'en' })).items)
    },
    async route(route, refreshedAfter = 0) {
      const flags = (await call('test')).status
      need(flags?.site_notmpban === true, 'Площадка не подтвердила отсутствие запрета продажи.')
      if (route === 'STEAM') {
        need(
          ['user_token', 'trade_check', 'site_online', 'steam_web_api_key'].every(
            (k) => flags[k] === true
          ),
          'Нужны трейд-ссылка, разрешённые обмены, Steam API для P2P и работающий MarketApp с продажами онлайн.'
        )
        await historyPage()
        await this.inventoryFresh(refreshedAfter)
      } else {
        need(route === 'ALFASKIN', 'Выберите способ передачи.')
        await this.alpha('WITHDRAW')
        await this.alpha('DEPOSIT')
      }
      return this.inventory(route)
    },
    async history(l) {
      const dict = (await call('', {}, null, null, 'full-history/all.json')).history
      need(dict && Object.hasOwn(dict, l.name), 'История этого имени недоступна.')
      const code = id(dict[l.name])
      need(
        Object.values(dict).filter((v) => String(v) === code).length === 1,
        'Неоднозначный ID истории.'
      )
      const data = await call('', {}, null, null, 'full-history/' + code + '.json')
      return summarizeHistory(data, code, l.name, now())
    },
    async book(l, listing = null, exit = false) {
      const r = await call('search-item-by-hash-name-specific', {
        hash_name: l.name,
        with_alfaskins: 1,
        lang: 'en'
      })
      need(r.currency === 'RUB' && classify(l.name))
      const data = list(r.data),
        rows = data.filter(
          (x) => x.market_hash_name === l.name && String(x.class) + '_' + String(x.instance) === l.key
        )
      const rivals = rows.filter(
        (x) =>
          String(x.id) !== String(exit ? listing : l.id) &&
          x.source === l.source &&
          (!x.currency || x.currency === 'RUB') &&
          (!x.tradable_after || Number(x.tradable_after) * 1000 <= now()) &&
          (x.tradable == null || [true, '1', 1].includes(x.tradable)) &&
          !x.extra?.phase &&
          wearMatches({ name: l.name, float: x.extra?.float })
      )
      const competitor = rivals.length
        ? rivals.reduce((low, x) => Math.min(low, minor(x.price)), Infinity)
        : null
      if (exit) return { competitor }
      const x = exact(data.filter((v) => String(v.id) === l.id))
      const f = x.extra?.float ?? null
      need(
        same(x, l) &&
          x.source === l.source &&
          !x.extra?.phase &&
          (x.tradable == null || [true, '1', 1].includes(x.tradable)) &&
          (x.asset == null || l.offerAsset == null || String(x.asset) === l.offerAsset) &&
          (!x.tradable_after || Number(x.tradable_after) * 1000 <= now()) &&
          (classify(l.name) === 'case' ||
            (f != null &&
              l.float != null &&
              Number(l.float) === Number(f) &&
              wearMatches({ name: l.name, float: f }))),
        'Источник, износ или доступность лота изменились.'
      )
      return { competitor, price: minor(x.price) }
    },
    async buy(p, before) {
      return call(
        'buy',
        {
          id: id(p.lot.id),
          price: minor(p.cap),
          custom_id: p.custom,
          buy_alfaskin: p.lot.source === 'ALFASKIN' ? 1 : 0,
          cur: 'RUB'
        },
        before
      )
    },
    async list(p, price, before) {
      if (p.lot.source === 'ALFASKIN') {
        const r = await call('alfaskin-mass-add-to-sale', { cur: 'RUB' }, before, {
          items: [{ id: p.inventory, price: minor(price) }]
        })
        const x = exact(list(r.items))
        need(
          r.success === true &&
            x.success === true &&
            x.currency === 'RUB' &&
            x.id === p.inventory &&
            id(x.asset) === p.asset &&
            minor(x.price) === price
        )
        return { listing: id(x.item_id), deposit: id(x.trade_id) }
      }
      const r = await call('add-to-sale', { id: id(p.asset), price: minor(price), cur: 'RUB' }, before)
      need(r.success === true)
      return { listing: id(r.item_id) }
    },
    async price(p, price, before) {
      const r = await call(
        'set-price',
        { item_id: id(p.listing), price: minor(price), cur: 'RUB' },
        before
      )
      need(r.success === true)
    }
  }
}
