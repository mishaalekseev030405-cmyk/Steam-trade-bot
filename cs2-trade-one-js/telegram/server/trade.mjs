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
  rate,
  walletNet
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
function seconds(t) {
  if (t == null) return 0
  need(
    (typeof t === 'string' || typeof t === 'number') && /^\d{1,10}$/.test(String(t)),
    'Не подтверждено время операции.'
  )
  return Number(t) * 1000
}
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
      if (p.state === 'locked' && p.unlockAt > now()) return p
      const proof = await api.steamProof(p)
      if (!proof) return p
      bind(proof.asset)
      if (p.steamTrade) need(p.steamTrade === proof.trade && (!p.tradeAt || proof.time === p.tradeAt))
      const receivedAt = p.tradeAt ? p.receivedAt : (proof.acceptedAt ?? proof.time)
      const unlockAt = Math.max(
        p.unlockAt || 0,
        p.until || 0,
        Math.max(proof.time, receivedAt) + 7 * DAY
      )
      if (!p.tradeAt || p.unlockAt !== unlockAt || p.state !== 'locked') {
        p = j.update(
          p,
          {
            steamTrade: proof.trade,
            proof: asset,
            tradeAt: proof.time,
            receivedAt,
            receiptSource: proof.acceptedAt ? 'offer' : p.receiptSource || 'trade',
            unlockAt,
            state: 'locked',
            unknown: false
          },
          'steam.receipt'
        )
      }
      if (now() < unlockAt || !delivered(info, now()) || !delivered(op, now())) return p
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
    if (!alpha(p)) await api.inventoryFresh(p.unlockAt)
    const items = await api.inventory(p.lot.source)
    const item = one(items.filter((x) => same(x, p.lot) && inventoryAsset(x, p.lot) === asset))
    if (!item) return p
    if (!alpha(p)) {
      const until = seconds(item.tradable_after)
      if (until > now()) return j.update(p, { unlockAt: until }, 'steam.extended')
    }
    if (!available(item)) return p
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
      {
        asset,
        inventory: String(item.id),
        state: 'held',
        receivedAt: p.receivedAt ?? now(),
        verifiedAt: now(),
        unknown: false
      },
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
    if (stage === 5) return cancelBuy(p, op, h)
    if (p.reversal || p.state === 'review') return p
    need([1, 2].includes(stage), 'Неизвестный статус покупки.')
    const paid = rub(h.paid)
    need(
      positive(paid) && paid <= p.cap && (!p.paid || paid === p.paid),
      'Сумма списания отличается от подтверждённой.'
    )
    scale(op.paid, paid)
    const until = Math.max(p.until || 0, seconds(op.settlement), seconds(h.settlement))
    const steamOffer =
      !alpha(p) && h.trade_id && String(h.trade_id) !== '0' ? id(h.trade_id) : p.steamOffer
    if (p.steamOffer && p.steamOffer !== steamOffer)
      return review(p, 'Изменился номер обмена Steam. Сверьте операцию.')
    if (p.stage === 2 && stage !== 2) return review(p, 'Стадия передачи изменилась. Сверьте операцию.')
    need(Number.isSafeInteger(until) && until >= 0)
    if (
      p.paid !== paid ||
      p.until !== until ||
      p.stage !== stage ||
      p.pending === 'buy' ||
      steamOffer !== p.steamOffer
    )
      p = j.update(
        p,
        {
          state: p.tradeAt ? 'locked' : 'receiving',
          paid,
          reserve: 0,
          stage,
          until,
          steamOffer,
          unlockAt: p.tradeAt ? Math.max(p.unlockAt, until) : undefined,
          pending: null,
          unknown: false
        },
        'debit'
      )
    if (stage === 2 && !p.asset) return assetProof(p, h, op)
    return p
  }
  function review(p, message) {
    if (p.state === 'review' && p.message === message) return p
    return j.update(p, { state: 'review', unknown: true, message }, 'review')
  }
  function changed(p, delta, kind) {
    if (Object.keys(delta).every((k) => JSON.stringify(p[k]) === JSON.stringify(delta[k]))) return p
    return j.update(p, delta, kind)
  }
  // Значения в operation-history сопоставляем с ценой из журнала, а не с общей суммой удержаний.
  function soldPrice(p, sale) {
    const amounts = [...new Set([p.ask, p.proposed].filter(positive))]
    const sold = one(amounts.filter((a) => rub(sale.price) === a || Number(sale.price) === a))
    need(positive(sold), 'Цена продажи требует сверки.')
    return sold
  }
  function saleFigures(p, sale) {
    const sold = soldPrice(p, sale)
    const received = value(sale.received, scale(sale.price, sold))
    need(positive(received) && received <= sold && sale.refund == null, 'Зачисление не подтверждено.')
    return { sold, received }
  }
  function expectedCash(p, all) {
    const base = p.saleBase ?? p.walletBase
    if (Number.isSafeInteger(base)) return base + walletNet(all)
    // В ранней версии сохранялся только остаток перед покупкой. Считать его базой
    // можно лишь без пересечения с другой сделкой. Иначе сверка остаётся открытой.
    if (all.some((q) => q.custom !== p.custom && (!q.closed || q.closed >= p.created))) return null
    if (!Number.isSafeInteger(p.cashBefore) || !positive(p.paid)) return null
    return p.cashBefore - p.paid
  }
  function verifiedCredit(p, ops, own, funds) {
    const all = j.all()
    // Сумма до выставления плюс подтверждённые операции бота между выставлением и сверкой.
    // При неподтверждённом стороннем движении средств не закрываем позицию по одному таймеру.
    const current = expectedCash(p, all)
    if (current === null) return false
    const expected = current + p.pendingCredit
    let otherMature = 0,
      otherHeld = 0
    for (const q of all) {
      if (q.custom === p.custom || q.state !== 'settling' || !q.pendingCredit || !q.listing) continue
      const sale = one(ops.filter((x) => x.event === 'sell' && String(x.item_id) === q.listing))
      if (!matches(sale, q.lot) || Number(sale.stage) !== 2 || sale.refund != null) continue
      if (saleFigures(q, sale).received !== q.pendingCredit) continue
      if (q.creditDue > now() || seconds(sale.settlement) > now()) otherHeld += q.pendingCredit
      else if (
        delivered(sale, now()) &&
        (q.saleBase ?? q.walletBase) === (p.saleBase ?? p.walletBase) &&
        !own.some((x) => String(x.item_id) === q.listing)
      )
        otherMature += q.pendingCredit
    }
    return funds.hold === otherHeld && funds.cash === expected + otherMature
  }
  async function settle(p, sale, ops, own) {
    if (p.reversal) return review(p, 'Стадия отменённой сделки изменилась. Требуется сверка.')
    const transferredAt = p.transferredAt ?? now()
    const creditDue = Math.max(
      p.creditDue || 0,
      p.state === 'settling' ? p.until || 0 : 0,
      seconds(sale.settlement),
      alpha(p) ? 0 : transferredAt + 7 * DAY
    )
    // Сначала сохраняем статус, даже если итоговая сумма или баланс временно недоступны.
    p = changed(
      p,
      {
        state: 'settling',
        transferredAt,
        creditDue,
        until: creditDue,
        pending: null,
        message: 'Ожидаю подтверждения доступного остатка и суммы продажи.'
      },
      'sale.wait'
    )
    if (sale.received == null || sale.price == null || sale.refund != null) return p
    const { sold, received } = saleFigures(p, sale)
    p = changed(
      p,
      {
        saleGross: sold,
        pendingCredit: received,
        expected: received - p.paid - p.entry - (p.exitCost ?? 0)
      },
      'sale.amount'
    )
    if (creditDue > now() || !delivered(sale, now()) || own.some((x) => String(x.item_id) === p.listing))
      return p
    const funds = await api.balance()
    if (!verifiedCredit(p, ops, own, funds)) return changed(p, { unknown: true }, 'credit.wait')
    return j.update(
      p,
      {
        received,
        sold,
        actualFee: sold - received,
        result: received - p.paid - p.entry - (p.exitCost ?? 0),
        changedFee: Math.abs(rate(sold, p.fee) - received) > 1,
        creditCash: funds.cash,
        pendingCredit: 0,
        state: 'closed',
        pending: null,
        unknown: false,
        closed: now(),
        lossRisk: 0,
        message: ''
      },
      'credit'
    )
  }
  async function cancelBuy(p, op, h) {
    const funds = await api.balance()
    let penalty = 0
    const payer = h.causer ?? op.causer
    function penaltyFor(refund, multiplier) {
      let sum = 0
      for (const row of Object.values(refund)) {
        need(
          row?.currency === 'RUB' && row.refund_id && payer === 'buyer',
          'Сумма штрафа требует сверки.'
        )
        sum += value(row.amount, multiplier)
      }
      return sum
    }
    if (op.refund) penalty = penaltyFor(op.refund, scale(op.paid, rub(h.paid)))
    if (h.refund) {
      const amount = penaltyFor(h.refund, 100)
      need(!op.refund || amount === penalty, 'Различаются данные штрафа.')
      penalty = amount
    }
    const deliveredBefore = !!(p.proof || p.asset || p.stage === 2 || op.refund || h.refund)
    let returnedTo = deliveredBefore ? 'unknown' : 'not_delivered',
      returned
    if (!alpha(p)) {
      returned = await api.reversal(p, false)
      const inventory = await api.inventory('STEAM')
      const present = inventory.some(
        (x) => [p.proof, p.asset].includes(String(x.id)) || (!p.proof && same(x, p.lot))
      )
      if (present) returnedTo = 'unknown'
      else if (returned) returnedTo = 'previous'
      else if (!deliveredBefore && (await api.steamProof(p))) returnedTo = 'unknown'
    }
    const prior = j.all().filter((x) => x.custom !== p.custom)
    const cashVerified =
      penalty <= p.cap &&
      funds.cash === (p.walletBase == null ? p.cashBefore : p.walletBase + walletNet(prior)) - penalty
    const reversal = {
      side: 'buy',
      returnedTo,
      asset: returned?.asset,
      trade: returned?.trade,
      penalty,
      cashVerified
    }
    if (!cashVerified || returnedTo === 'unknown' || p.listing || (p.pending && p.pending !== 'buy'))
      return changed(
        p,
        {
          state: 'review',
          unknown: true,
          reversal,
          message: 'Отмена покупки. Жду сверки возврата предмета и денег.'
        },
        'refund.wait'
      )
    return j.update(
      p,
      {
        state: 'refund',
        pending: null,
        unknown: false,
        penalty,
        reversal,
        result: -penalty || 0,
        reserve: 0,
        closed: now(),
        lossRisk: 0,
        message: ''
      },
      'refund'
    )
  }
  async function cancelSale(p, sale, own) {
    const funds = await api.balance()
    const receipt = alpha(p) ? null : await api.reversal(p, true)
    const asset = receipt?.asset ?? (!p.transferredAt ? p.asset : null)
    const items = await api.inventory(p.lot.source)
    const item = asset && one(items.filter((x) => same(x, p.lot) && inventoryAsset(x, p.lot) === asset))
    const returnedTo = item && !own.some((x) => String(x.item_id) === p.listing) ? 'owner' : 'unknown'
    let compensation = 0,
      known = true
    if (sale.refund) {
      const row = sale.refund.seller
      if (sale.causer === 'buyer' && row?.currency === 'RUB' && row.refund_id) {
        compensation = value(row.amount, scale(sale.price, soldPrice(p, sale)))
        known = positive(compensation) && compensation <= soldPrice(p, sale)
      } else known = false
    }
    const prior = j.all().filter((x) => x.custom !== p.custom)
    const baseline = expectedCash(p, [...prior, { ...p, reversal: null }])
    const cashVerified =
      known && baseline !== null && funds.hold === 0 && funds.cash === baseline + compensation
    const reversal = {
      side: 'sell',
      returnedTo,
      asset: returnedTo === 'owner' ? asset : null,
      trade: receipt?.trade,
      compensation,
      cashVerified
    }
    return changed(
      p,
      {
        reversal,
        state: 'review',
        pendingCredit: 0,
        expected: 0,
        unknown: true,
        message:
          'Продажа отменена. Автоматическое повторное выставление запрещено. Сверьте операцию на площадке.'
      },
      'sale.reversal'
    )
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
        if (Number(sale.stage) === 5) return cancelSale(p, sale, own)
        if (Number(sale.stage) === 2) return settle(p, sale, ops, own)
        need(Number(sale.stage) === 1)
        if (p.transferredAt || p.reversal)
          return review(p, 'Изменилась стадия передачи. Проверьте историю продажи.')
        if (p.state !== 'transfer') return j.update(p, { state: 'transfer' }, 'sale.wait')
        return p
      }
    }
    if (['review', 'settling', 'transfer'].includes(p.state)) return p
    if (p.state === 'held' && !p.pending) {
      if (!alpha(p) && seconds(purchase.settlement) > p.unlockAt)
        return j.update(p, { unlockAt: seconds(purchase.settlement) }, 'steam.extended')
      return p
    }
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
    const listingSteam = p.state === 'held' && !alpha(p)
    if (listingSteam) {
      if (!p.tradeAt) {
        const proof = await api.steamProof(p)
        need(
          proof && proof.asset === p.asset && proof.trade === p.steamTrade,
          'Нужна квитанция прежней покупки.'
        )
        p = j.update(
          p,
          {
            tradeAt: proof.time,
            receivedAt: proof.time,
            receiptSource: 'trade',
            unlockAt: Math.max(p.until || 0, proof.time + 7 * DAY)
          },
          'steam.legacy'
        )
      }
      if (now() < p.unlockAt) return p
      const fresh = await api.info(p.custom)
      need(
        fresh &&
          same(fresh, p.lot) &&
          fresh.currency === 'RUB' &&
          isSelf(fresh) &&
          id(fresh.item_id) === p.lot.id &&
          Number(fresh.stage) === 2 &&
          rub(fresh.paid) === p.paid,
        'Перед выставлением статус покупки не подтвердился.'
      )
      if (seconds(fresh.settlement) > now())
        return j.update(p, { unlockAt: seconds(fresh.settlement) }, 'steam.extended')
      need(delivered(fresh, now()), 'Нет подтверждения окончания защиты.')
      const proof = await api.steamProof(p)
      need(
        proof?.asset === p.asset && proof.trade === p.steamTrade && proof.time === p.tradeAt,
        'Сверьте обмен Steam после разблокировки.'
      )
    }
    const inventory = await api.route(p.lot.source, listingSteam ? p.unlockAt : 0)
    const own = await api.own()
    if (p.state === 'held') {
      const item = one(
        inventory.filter(
          (x) => same(x, p.lot) && inventoryAsset(x, p.lot) === p.asset && String(x.id) === p.inventory
        )
      )
      if (listingSteam && item && seconds(item.tradable_after) > now())
        return j.update(p, { unlockAt: seconds(item.tradable_after) }, 'steam.extended')
      need(
        available(item) &&
          seconds(item.tradable_after) <= now() &&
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
    if (!alpha(p))
      need(positive(book.competitor), 'Нет актуального конкурента для сверки цены после разблокировки.')
    const q = target(p.lot, h, book.competitor, now(), 20, true)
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
      p = j.intent(p, kind, price, c, Math.max(0, -e.diff), q.gross, funds.cash)
    }
    await account(c)
    const funds = await api.balance()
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
