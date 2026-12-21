import { randomUUID } from 'node:crypto'
import { id, rub, same } from './exchange.mjs'
import {
  DAY,
  need,
  validate,
  positive,
  open,
  plan,
  target,
  economics,
  exitPrice,
  totals,
  reason,
  rate
} from './strategy.mjs'
import { classify } from '../tgcloud/lib/rules.js'
import { validTime } from '../tgcloud/lib/market.js'

const alpha = (p) => p.lot.source === 'ALFASKIN'
const one = (a) => {
  need(a.length <= 1, 'Несколько совпадений. Требуется сверка.')
  return a[0]
}
const delivered = (r, t) =>
  r.settlement != null && /^\d+$/.test(String(r.settlement)) && Number(r.settlement) * 1000 <= t
const seconds = (t) => Number(t || 0) * 1000
const isSelf = (x) => x.for == null || String(x.for) === '0' || x.for === ''
function matches(o, l) {
  return o && same(o, l) && o.currency === 'RUB' && Number(o.app) === 730 && isSelf(o)
}
function inventoryAsset(x, l) {
  return id(l.source === 'STEAM' ? x.id : x.assetid)
}
function available(x) {
  return [true, 1, '1'].includes(x?.tradable)
}
function receipt(x, p) {
  need(
    matches(x, p.lot) && id(x.item_id) === p.lot.id && x.custom_id === p.custom && x.event === 'buy',
    'Нет точной связи покупки с журналом.'
  )
}
// У истории операций встречаются целые минимальные единицы. Масштаб должен
// однозначно совпасть с ценой, подтверждённой другим методом или журналом.
function scale(raw, anchor) {
  const values = []
  if (rub(raw) === anchor) values.push(100)
  if (/^\d+$/.test(String(raw)) && Number(raw) === anchor) values.push(1)
  need(values.length === 1, 'Не удалось подтвердить единицы цены операции.')
  return values[0]
}
function value(raw, k) {
  if (k === 100) return rub(raw)
  need(/^\d+$/.test(String(raw)) && Number.isSafeInteger(Number(raw)))
  return Number(raw)
}
function identity(x, p) {
  return (
    same(x, p.lot) && x.source === p.lot.source && x.currency === 'RUB' && String(x.assetid) === p.asset
  )
}
export function trader({ j, api, now = Date.now, state, canRun = () => true }) {
  let note = '',
    lastChecked = 0,
    busy = false,
    lastBatch = ''
  const account = async (c) => {
    const account = await api.identity()
    need(!c.account || account === c.account, 'Изменился Steam ID. Торговые действия заблокированы.')
    return account
  }
  const preflight = async (c) => {
    validate(c)
    const steam = await account(c)
    const inventory = await api.route(c.route)
    const own = await api.own()
    await api.operations(now() - DAY, now())
    const balance = await api.balance()
    return { steam, inventory, own, ...balance }
  }
  const guard = (c, t) => {
    need(
      canRun() && now() - t >= 0 && now() - t < 12000 && j.config().revision === c.revision,
      'Проверка устарела или режим изменён.'
    )
  }
  const allowed = (l, search) => {
    need(
      search?.on && !search.job && !search.last?.incomplete && !search.failed && !(search.wait > now()),
      'Дождитесь включённого поиска и окончания цикла.'
    )
    need(
      validTime(l.at, now()) &&
        !l.conflict &&
        !l.ambiguous &&
        l.source &&
        /^[1-9]\d{0,23}$/.test(l.offerAsset) &&
        (search.type === 'all' || classify(l.name) === search.type) &&
        l.currency === 'RUB' &&
        l.price >= search.f.min &&
        l.price <= search.f.max &&
        (search.scope !== 'watch' || search.watch.includes(l.name)) &&
        !(search.hidden || []).some(([i, v]) => i === l.id && l.price >= v),
      'Фильтр, скрытие или возраст цены исключают покупку.'
    )
  }
  async function enter(candidate) {
    const c = j.config()
    need(c.mode === 'run' && candidate.source === c.route, 'Покупки выключены.')
    const s = state()
    allowed(candidate, s)
    const { steam, inventory, own } = await preflight(c)
    need(
      c.account === steam && !own.some((x) => String(x.item_id) === candidate.id),
      'Нельзя покупать свой лот.'
    )
    if (candidate.source === 'ALFASKIN')
      need(
        !inventory.some((x) => String(x.assetid) === candidate.offerAsset),
        'Предмет уже в вашем инвентаре.'
      )
    const prior = inventory.filter((x) => same(x, candidate)).map((x) => inventoryAsset(x, candidate))
    need(!prior.length, 'В инвентаре уже есть такая разновидность. Защита от путаницы.')
    const history = await api.history(candidate)
    const t = now()
    const b = await api.book(candidate)
    need(positive(b.competitor), 'Нет актуального конкурента той же разновидности и способа передачи.')
    const lot = { ...candidate, price: b.price }
    delete lot.series
    delete lot.rival
    const quote = plan(lot, history, b.competitor, c, now(), s.f.sales)
    need(quote.pass, 'После перепроверки сделка ниже порогов.')
    await account(c)
    const { cash } = await api.balance()
    const intent = { lot, c, quote, cash, prior, custom: randomUUID() }
    let p
    const r = await api.buy({ lot, cap: lot.price, custom: intent.custom }, () => {
      guard(c, t)
      const current = state()
      allowed(lot, current)
      need(
        s.config === current.config && quote.cost <= current.f.limit,
        'Фильтры изменились или превышен лимит.'
      )
      p = j.reserve(intent)
    })
    if (r.success === false && [3, 5, 6, 7, 8, 12, 20, 21].includes(Number(r.code)))
      return j.update(
        p,
        {
          state: 'rejected',
          pending: null,
          unknown: false,
          result: 0,
          reserve: 0,
          closed: now(),
          message: 'Покупка отклонена площадкой. Код ' + Number(r.code)
        },
        'refusal'
      )
    need(
      r.success === true && id(r.id) === lot.id,
      'Ответ покупки неоднозначен. Резерв сохранён до сверки.'
    )
    return j.update(p, { state: 'receiving', pending: null, unknown: false }, 'ack.buy')
  }
  async function assetProof(p, info, op) {
    let asset = p.proof
    const bind = (candidate) => {
      const verified = id(candidate)
      need(!asset || asset === verified, 'Источники указывают разные asset ID. Продажа заблокирована.')
      asset = verified
    }
    // В items отображается в том числе asset посредника. Он не подтверждает право продажи.
    let inventoryId
    if (!alpha(p)) {
      if (!delivered(info, now()) || !delivered(op, now()) || now() < p.created + 7 * DAY) return p
      const proof = await api.steamProof(p)
      if (!proof) return p
      bind(proof.asset)
      if (p.steamTrade) need(p.steamTrade === proof.trade)
      else p = j.update(p, { steamTrade: proof.trade, proof: asset }, 'steam.receipt')
    }
    if (alpha(p)) {
      if (info.assetid && op.assetid && id(info.assetid) === id(op.assetid)) bind(info.assetid)
      // Для цифрового предмета требуем неизменный asset из исходной выгрузки
      // или явное соответствие после переноса, указанное площадкой.
      const records = await api.alpha('WITHDRAW')
      const proof = one(
        records
          .filter((r) => r.type === 'WITHDRAW' && r.stage === 'SUCCESS')
          .flatMap((r) => r.items || [])
          .filter(
            (x) =>
              String(x.market_item_id) === p.lot.id &&
              Number(x.appid) === 730 &&
              Number(x.contextid) === 2 &&
              x.id?.new
          )
      )
      if (proof) {
        bind(proof.assetid)
        inventoryId = String(proof.id.new)
      } else if (!asset && p.lot.offerAsset) bind(p.lot.offerAsset)
    }
    if (asset && (asset !== p.proof || (inventoryId && inventoryId !== p.alphaId)))
      p = j.update(p, { proof: asset, alphaId: inventoryId ?? null }, 'proof')
    if (!asset) return p
    const items = await api.inventory(p.lot.source)
    const item = one(items.filter((x) => same(x, p.lot) && inventoryAsset(x, p.lot) === asset))
    if (!item || !available(item)) return p
    need(
      !p.prior.includes(asset) &&
        (!alpha(p) ||
          (item.source === 'ALFASKIN' &&
            item.currency === 'RUB' &&
            typeof item.id === 'string' &&
            item.id.length > 0 &&
            item.id.length <= 256 &&
            (!p.alphaId || item.id === p.alphaId))),
      'Владение не подтверждено.'
    )
    return j.update(
      p,
      { asset, inventory: String(item.id), state: 'held', receivedAt: now(), unknown: false },
      'received'
    )
  }
  async function reconcileBuy(p, ops) {
    const op = one(ops.filter((x) => x.event === 'buy' && x.custom_id === p.custom))
    if (!op) {
      // Маркет мог принять запрос до разрыва. Отсутствие строки не означает отказ.
      if (p.pending === 'buy') await api.info(p.custom)
      return p
    }
    receipt(op, p)
    const h = await api.info(p.custom)
    need(
      h &&
        same(h, p.lot) &&
        h.currency === 'RUB' &&
        id(h.item_id) === p.lot.id &&
        isSelf(h) &&
        String(h.stage) === String(op.stage),
      'Покупка ещё не сверена по двум источникам.'
    )
    const stage = Number(h.stage)
    if (stage === 5) {
      const { cash } = await api.balance()
      let penalty = 0
      const refund = op.refund ?? h.refund
      if (refund) {
        const k = scale(op.paid, rub(h.paid))
        for (const x of Object.values(refund)) {
          need(
            x?.currency === 'RUB' && x.refund_id && h.causer === 'buyer',
            'Сумма возврата требует сверки.'
          )
          penalty += value(x.amount, k)
        }
      }
      if (
        cash !== p.cashBefore - penalty ||
        penalty > p.cap ||
        p.listing ||
        (p.pending && p.pending !== 'buy')
      )
        return review(p, 'Сделка отменена. Дождитесь сверки возврата, штрафа и баланса.')
      return j.update(
        p,
        {
          pending: null,
          state: 'refund',
          unknown: false,
          reserve: 0,
          result: -penalty || 0,
          closed: now(),
          lossRisk: 0
        },
        'refund'
      )
    }
    need([1, 2].includes(stage), 'Неизвестный статус покупки.')
    const paid = rub(h.paid)
    need(
      positive(paid) && paid <= p.cap && (!p.paid || paid === p.paid),
      'Сумма списания отличается от подтверждённой.'
    )
    scale(op.paid, paid)
    const until = Math.max(seconds(op.settlement), seconds(h.settlement))
    need(Number.isSafeInteger(until) && until >= 0)
    if (p.paid !== paid || p.until !== until || p.stage !== stage || p.pending === 'buy')
      p = j.update(
        p,
        { state: 'receiving', paid, reserve: 0, stage, until, pending: null, unknown: false },
        'debit'
      )
    if (stage === 2 && !p.asset) return assetProof(p, h, op)
    return p
  }
  function review(p, message) {
    if (p.state === 'review' && p.message === message) return p
    return j.update(p, { state: 'review', unknown: true, message }, 'review')
  }
  async function sync(p, ops, own) {
    const purchase = one(ops.filter((x) => x.event === 'buy' && x.custom_id === p.custom))
    if (!p.asset || Number(purchase?.stage) === 5) return reconcileBuy(p, ops)
    need(purchase, 'Нет подтверждения покупки в истории. Ожидаю следующей сверки.')
    receipt(purchase, p)
    need(Number(purchase.stage) === 2 && scale(purchase.paid, p.paid))
    if (p.state === 'review' && !p.listing) return p
    if (p.listing) {
      const sale = one(ops.filter((x) => x.event === 'sell' && String(x.item_id) === p.listing))
      if (sale) {
        need(matches(sale, p.lot), 'Операция продажи не соответствует позиции.')
        if (Number(sale.stage) === 5)
          return review(
            p,
            'Продажа отменена. Проверьте возврат предмета и компенсацию. Повторное выставление заблокировано.'
          )
        if (
          Number(sale.stage) === 2 &&
          delivered(sale, now()) &&
          (alpha(p) ||
            Number(sale.settlement) > 0 ||
            (positive(Number(sale.time)) && seconds(sale.time) + 7 * DAY <= now())) &&
          !own.some((x) => String(x.item_id) === p.listing)
        ) {
          const amounts = [...new Set([p.ask, p.proposed].filter(positive))]
          const matchesPrice = amounts.filter((a) => rub(sale.price) === a || Number(sale.price) === a)
          const sold = one(matchesPrice)
          need(positive(sold), 'Цена продажи требует сверки.')
          const received = value(sale.received, scale(sale.price, sold))
          need(
            positive(received) && received <= sold && sale.refund == null,
            'Зачисление не подтверждено.'
          )
          const funds = await api.balance()
          if (funds.hold >= received) {
            if (p.state === 'settling') return p
            return j.update(p, { state: 'settling' }, 'credit.wait')
          }
          const result = received - p.paid - p.entry - (p.exitCost ?? 0)
          return j.update(
            p,
            {
              received,
              result,
              actualFee: sold - received,
              changedFee: Math.abs(rate(sold, p.fee) - received) > 1,
              sold,
              state: 'closed',
              pending: null,
              unknown: false,
              closed: now(),
              lossRisk: 0
            },
            'credit'
          )
        }
        need([1, 2].includes(Number(sale.stage)))
        const state = Number(sale.stage) === 2 ? 'settling' : 'transfer'
        const until = seconds(sale.settlement)
        if (p.state !== state || p.until !== until) return j.update(p, { state, until }, 'sale.wait')
        return p
      }
    }
    if (p.state === 'review') return p
    if (p.state === 'held' && !p.pending) return p
    const listed = one(
      own.filter((x) => identity(x, p) && (!p.listing || String(x.item_id) === p.listing))
    )
    if (!listed) {
      if (p.state === 'listed' && !p.unknown)
        return j.update(p, { unknown: true, message: 'Лот исчез. Идёт проверка зачисления.' }, 'missing')
      return p
    }
    if (Number(listed.status) === 2) {
      if (p.state !== 'transfer')
        return j.update(p, { state: 'transfer', listing: id(listed.item_id) }, 'transfer')
      return p
    }
    if (Number(listed.status) !== 1) return p
    const ask = rub(listed.price)
    if (p.pending === 'price' && ask === p.ask && now() - p.requested < 120000) return p
    if ((p.pending && ask !== p.proposed) || (!p.pending && ask !== p.ask))
      return review(p, 'Цена на площадке отличается. Автоматические изменения заблокированы.')
    if (p.state !== 'listed' || p.pending || p.unknown)
      return j.update(
        p,
        {
          listing: id(listed.item_id),
          ask,
          lossRisk: p.proposedLoss ?? p.lossRisk,
          proposed: null,
          pending: null,
          unknown: false,
          state: 'listed',
          message: ''
        },
        'listed'
      )
    return p
  }
  async function sell(p, c) {
    if (c.mode === 'stop' || !['held', 'listed'].includes(p.state) || p.pending || p.unknown) return p
    const inventory = await api.route(p.lot.source)
    const own = await api.own()
    if (p.state === 'held') {
      const item = one(
        inventory.filter(
          (x) => same(x, p.lot) && inventoryAsset(x, p.lot) === p.asset && String(x.id) === p.inventory
        )
      )
      need(
        available(item) &&
          (!alpha(p) || (item.source === 'ALFASKIN' && item.currency === 'RUB')) &&
          !own.some((x) => String(x.assetid) === p.asset),
        'Предмет отсутствует, удерживается или уже выставлен.'
      )
    } else {
      const row = one(own.filter((x) => String(x.item_id) === p.listing))
      need(
        identity(row, p) && Number(row.status) === 1 && rub(row.price) === p.ask,
        'Перед изменением цены лот не подтверждён.'
      )
    }
    const h = await api.history(p.lot)
    const t = now()
    const book = await api.book(p.lot, p.listing, true)
    const q = target(p.lot, h, book.competitor, now())
    const a = totals(j.all(), c, now())
    const price = exitPrice(p, q.gross, c, c.daily - a.loss - a.exposedLoss + p.lossRisk)
    const e = economics(p.paid, price, c, p.entry)
    if (p.state === 'listed' && price === p.ask) {
      if (p.expected !== e.diff || p.fee !== c.fee || p.exitCost !== c.sellCost)
        return j.update(
          p,
          { fee: c.fee, expected: e.diff, exitCost: c.sellCost, lossRisk: Math.max(-e.diff, 0) },
          'mark'
        )
      return p
    }
    const kind = p.state === 'held' ? 'list' : 'price'
    const before = () => {
      guard(c, t)
      p = j.intent(p, kind, price, c, Math.max(0, -e.diff))
    }
    await account(c)
    await api.balance()
    const ack = kind === 'list' ? await api.list(p, price, before) : await api.price(p, price, before)
    return j.update(
      p,
      {
        ...ack,
        state: kind === 'list' ? 'listing' : 'repricing',
        expected: e.diff,
        exitCost: c.sellCost
      },
      'ack.' + kind
    )
  }
  const marked = new Map()
  async function manage(p, snapshot = null) {
    const c = j.config()
    if (!snapshot) await account(c)
    const ops = snapshot?.ops ?? (await api.operations(p.created, now()))
    const own = snapshot?.own ?? (await api.own())
    p = await sync(p, ops, own)
    if (!open(p)) {
      marked.delete(p.custom)
      return p
    }
    if (snapshot && p.state === 'listed') {
      const prev = marked.get(p.custom)
      if (prev?.rev === c.revision && now() - prev.time < 300000) return p
    }
    const saved = await sell(p, c)
    if (saved.state === 'listed') marked.set(p.custom, { time: now(), rev: c.revision })
    return saved
  }
  async function cycle(candidates = []) {
    if (busy || !api.ready) return
    busy = true
    try {
      const live = j.all().filter(open)
      let failed = false,
        snapshot
      if (live.length) {
        try {
          await account(j.config())
          const ops = await api.operations(Math.min(...live.map((p) => p.created)), now())
          snapshot = { ops, own: await api.own() }
        } catch (e) {
          note = reason(e)
          return
        }
      }
      for (const p of live) {
        if (!canRun()) return
        try {
          await manage(p, snapshot)
        } catch (e) {
          failed = true
          note = reason(e)
        }
      }
      const c = j.config()
      if (!failed && c.mode === 'run' && canRun()) {
        const s = state()
        if (s?.on && !s.job && s.last && !(s.wait > now())) {
          const batch = String(s.last.started) + '-' + c.revision
          if (batch !== lastBatch) {
            lastBatch = batch
            const eligible = []
            const existing = new Set(j.all().map((p) => p.lot.id))
            for (const l of candidates) {
              if (l.source !== c.route || existing.has(l.id)) continue
              try {
                allowed(l, s)
                const q = plan(l, l.series, l.rival?.price, c, now(), s.f.sales)
                if (q.pass) eligible.push([l, q.diff])
              } catch {}
            }
            note = 'Подходящих лотов по торговым порогам нет.'
            for (const [l] of eligible.sort((a, b) => b[1] - a[1]).slice(0, 4)) {
              if (!canRun()) return
              try {
                const p = await enter(l)
                note = p.message || 'Запрос отправлен. Ожидаю подтверждение покупки.'
                break
              } catch (e) {
                note = reason(e)
                if (j.all().some((p) => p.pending || p.unknown) || j.config().mode !== 'run') break
              }
            }
          }
        }
      }
      if (!failed && c.mode !== 'run') note = ''
      lastChecked = now()
    } finally {
      busy = false
    }
  }
  return { enter, manage, preflight, account, cycle, status: () => ({ note, lastChecked, busy }) }
}
