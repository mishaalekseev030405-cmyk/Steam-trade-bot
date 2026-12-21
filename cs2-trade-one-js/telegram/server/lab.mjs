import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openKV } from './run.mjs'
import { market } from './exchange.mjs'
import { journal } from './journal.mjs'
import { trader } from './trade.mjs'
import { initial } from '../tgcloud/lib/run.js'
import { DAY } from './strategy.mjs'
import { summarizeHistory } from '../tgcloud/lib/estimate.js'
export function laboratory(t, source = 'ALFASKIN') {
  const dir = mkdtempSync(join(tmpdir(), 'trade-lab-')),
    file = join(dir, 't.sqlite')
  const time = { value: 1800000000000 },
    now = () => time.value
  const steam = '76561198000000000'
  const name = 'Series 0 Case'
  const lot = {
    id: '1000',
    offerAsset: source === 'STEAM' ? '777' : '888',
    name,
    key: '10_0',
    price: 30000,
    at: now() - 1000,
    source,
    currency: 'RUB',
    phase: '',
    realInstance: '0',
    float: null
  }
  const l = {
    t: time,
    now,
    lot,
    file,
    steam,
    source,
    book: 30000,
    competitor: 46000,
    steamHistory: [],
    median: 450,
    cash: 1000,
    hold: 0,
    inventory: [],
    own: [],
    ops: [],
    offers: [],
    calls: [],
    posted: [],
    errors: {},
    flags: {
      site_notmpban: true,
      site_online: true,
      user_token: true,
      steam_web_api_key: true,
      trade_check: true
    },
    search: { ...initial(), last: { started: now() }, lots: [lot] },
    settings: {
      budget: 90000,
      perName: 60000,
      perBuy: 40000,
      count: 3,
      daily: 10000,
      fee: 1000,
      route: source
    }
  }
  const tag = { market_hash_name: name, classid: 10, instanceid: 0, source, currency: 'RUB' }
  const trx = {
    app: 730,
    market_hash_name: name,
    class: '10',
    instance: '0',
    currency: 'RUB',
    for: null
  }
  const history = () => ({
    time: Math.floor(now() / 1000) - 60,
    data: {
      id: 1234,
      format: ['timestamp', 'price_rub', 'price_usd', 'price_eur', 'phase'],
      sales7d: { RUB: 38 },
      history: Array.from({ length: 38 }, (_, k) => [
        Math.floor(now() / 1000) - 60 - k * 15000,
        l.median,
        1,
        1,
        ''
      ])
    }
  })
  lot.series = summarizeHistory(history(), '1234', name, now())
  const pages = { pageInfo: { hasNextPage: false } }
  const route = async ({ method: m, params: a, body, publicPath }) => {
    if (publicPath === 'full-history/all.json') return { history: { [name]: 1234 } }
    if (publicPath === 'full-history/1234.json') return history()
    if (m === 'get-my-steam-id') return { steamid64: l.steam }
    if (m === 'get-money')
      return { currency: l.currency || 'RUB', money: l.cash, money_settlement: l.hold }
    if (m === 'test') return { status: l.flags }
    if (m === 'items') return { items: l.own }
    if (m === 'my-inventory' || m === 'alfaskin-inventory') return { items: l.inventory, ...pages }
    if (m === 'inventory-status')
      return { is_updating: false, last_time_success_update: Math.floor(now() / 1000) - 20 }
    if (m === 'alfaskin-trades') return { offers: l.offers.filter((x) => x.type === a.type), ...pages }
    if (m === 'operation-history') return { data: l.ops }
    if (m === 'get-buy-info-by-custom-id') return { data: l.info }
    if (m === 'search-item-by-hash-name-specific') {
      const x = {
        id: 1000,
        market_hash_name: name,
        class: 10,
        instance: 0,
        price: l.book,
        source,
        extra: { phase: '' },
        ...l.change
      }
      return {
        currency: 'RUB',
        data: [...(l.book ? [x] : []), ...(l.competitor ? [{ ...x, id: 500, price: l.competitor }] : [])]
      }
    }
    l.posted.push({ m, a, body, intent: l.j.all()[0] })
    if (m === 'buy') {
      l.book = 0
      l.cash -= a.price / 100
      l.info = { ...tag, instance: '0', item_id: a.id, paid: a.price / 100, stage: '1', settlement: 0 }
      l.ops.push({
        ...trx,
        item_id: a.id,
        event: 'buy',
        custom_id: a.custom_id,
        stage: '1',
        settlement: 0,
        paid: String(a.price)
      })
      return { id: a.id }
    }
    if (m === 'add-to-sale' || m === 'alfaskin-mass-add-to-sale') {
      const price = body?.items[0].price ?? a.price
      l.inventory = []
      l.own = [
        { ...tag, item_id: '2000', assetid: '888', price: price / 100, status: '1', settlement: 0 }
      ]
      return body
        ? {
            items: [
              {
                id: 'YWJj',
                success: true,
                asset: 888,
                item_id: 2000,
                trade_id: 67,
                price,
                currency: 'RUB'
              }
            ]
          }
        : { item_id: 2000 }
    }
    if (m === 'set-price') {
      l.own[0].price = a.price / 100
      return {}
    }
    throw Error('Неожиданный метод')
  }
  const send = async (args) => {
    const m = args.method || args.publicPath
    l.calls.push(m)
    if (l.before) await l.before(m, args)
    if (l.errors[m]) return l.errors[m]
    const data = await route(args)
    if (l.break === m) throw Error('Network failed')
    return { status: 200, data: { success: true, ...structuredClone(data) } }
  }
  l.api = market({
    key: 'fixture',
    steamKey: 'A'.repeat(32),
    readSteam: async (_, input) => {
      if (l.steamOffline) throw Error('unavailable')
      if (l.pages) return l.pages(input)
      return { response: { trades: structuredClone(l.steamHistory) } }
    },
    pace: async () => {},
    now,
    send
  })
  l.restart = () => {
    l.kv?.close()
    l.kv = openKV(file, now)
    l.kv.add('vps:owner', '7')
    l.j = journal(l.kv.sql, '7', now)
    l.worker = trader({ api: l.api, j: l.j, now, state: () => l.search })
  }
  l.restart()
  l.activate = (patch = {}) => {
    const c = l.j.settings({ ...l.settings, ...patch })
    return l.j.activate(steam, c.revision)
  }
  l.buy = async () => l.worker.enter(lot)
  l.position = () => l.j.all()[0]
  l.sync = () => l.worker.manage(l.position())
  l.receive = () => {
    const until = source === 'STEAM' ? Math.floor(now() / 1000) + 7 * 86400 : 0
    for (const x of [l.info, l.ops[0]]) {
      x.stage = '2'
      x.settlement = until
    }
    if (source === 'ALFASKIN')
      l.offers = [
        {
          type: 'WITHDRAW',
          stage: 'SUCCESS',
          items: [
            { appid: 730, contextid: 2, market_item_id: 1000, id: { new: 'YWJj' }, assetid: '888' }
          ]
        }
      ]
    else {
      l.own = [{ ...tag, item_id: '1000', assetid: '777', status: '4', botid: '123', settlement: until }]
      l.steamHistory = [
        {
          status: 3,
          tradeid: '98765',
          time_init: Math.floor(now() / 1000),
          assets_received: [
            {
              appid: 730,
              contextid: '2',
              assetid: '777',
              new_assetid: '888',
              new_contextid: '2',
              amount: '1',
              classid: '10',
              instanceid: '0'
            }
          ]
        }
      ]
    }
    l.inventory = [{ ...tag, assetid: 888, id: source === 'STEAM' ? '888' : 'YWJj', tradable: true }]
  }
  l.final = (gross = 40500, received = 36450, wait = true) => {
    l.own = []
    l.ops[1] = {
      ...trx,
      item_id: 2000,
      stage: '2',
      price: String(gross),
      received: String(received),
      event: 'sell',
      settlement: wait ? (now() + DAY) / 1000 : 0
    }
  }
  t.after(() => {
    l.kv.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return l
}
