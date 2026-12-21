import { validOwner } from '../tgcloud/lib/chat.js'
import {
  initialConfig,
  fields,
  need,
  validate,
  permit,
  totals,
  open,
  positive,
  walletNet
} from './strategy.mjs'

export function migrate(db) {
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;
 BEGIN IMMEDIATE;
 CREATE TABLE IF NOT EXISTS trade_control(singleton INTEGER PRIMARY KEY CHECK(singleton=1),owner TEXT NOT NULL,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS trade_positions(
 custom TEXT PRIMARY KEY,lot TEXT NOT NULL UNIQUE,asset TEXT UNIQUE,listing TEXT UNIQUE,version INTEGER NOT NULL,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS trade_events(seq INTEGER PRIMARY KEY,at INTEGER NOT NULL,custom TEXT,kind TEXT NOT NULL,details TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS trade_schema(version INTEGER PRIMARY KEY CHECK(version=1));
 INSERT OR IGNORE INTO trade_schema VALUES(1);
 COMMIT;`)
  need(
    db.prepare('SELECT version FROM trade_schema').get()?.version === 1,
    'Неизвестная версия журнала.'
  )
}
const encode = JSON.stringify
const parse = (x) => (x ? JSON.parse(x.body) : null)
export function journal(db, owner, now = Date.now) {
  need(validOwner(owner), 'Владелец не привязан.')
  migrate(db)
  const get = () => db.prepare('SELECT * FROM trade_control WHERE singleton=1').get()
  const atomic = (fn) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const x = fn()
      db.exec('COMMIT')
      return x
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  db.prepare('INSERT OR IGNORE INTO trade_control VALUES(1,?,?)').run(owner, encode(initialConfig()))
  function config() {
    const row = get()
    need(row?.owner === owner, 'Торговый журнал привязан к другому владельцу.')
    return parse(row)
  }
  config()
  const event = (p, kind, details) =>
    db
      .prepare('INSERT INTO trade_events(at,custom,kind,details) VALUES(?,?,?,?)')
      .run(now(), p?.custom ?? null, kind, encode(details))
  const all = () => db.prepare('SELECT body FROM trade_positions ORDER BY rowid DESC').all().map(parse)
  const find = (custom) =>
    parse(db.prepare('SELECT body FROM trade_positions WHERE custom=?').get(custom))
  function control(fn, rev) {
    return atomic(() => {
      const c = config()
      need(rev == null || rev === c.revision, 'Настройки изменились. Откройте торговлю заново.')
      fn(c)
      c.revision++
      db.prepare('UPDATE trade_control SET body=? WHERE singleton=1').run(encode(c))
      event(null, 'control', { mode: c.mode, revision: c.revision, allowLoss: c.allowLoss })
      return c
    })
  }
  function write(prev, delta, kind) {
    const p = { ...prev, ...delta, v: prev.v + 1, updated: now() }
    if (prev.v === 0)
      db.prepare('INSERT INTO trade_positions VALUES(?,?,NULL,NULL,?,?)').run(
        p.custom,
        p.lot.id,
        p.v,
        encode(p)
      )
    else
      need(
        db
          .prepare(
            'UPDATE trade_positions SET body=?,asset=?,listing=?,version=? WHERE custom=? AND version=?'
          )
          .run(encode(p), p.asset || null, p.listing || null, p.v, p.custom, prev.v).changes === 1,
        'Позиция уже изменена.'
      )
    event(p, kind, {
      lot: p.lot.id,
      asset: p.asset,
      listing: p.listing,
      state: p.state,
      cap: p.cap,
      reserve: p.reserve,
      paid: p.paid,
      proposed: p.proposed,
      received: p.received,
      receivedAt: p.receivedAt,
      unlockAt: p.unlockAt,
      steamTrade: p.steamTrade,
      creditDue: p.creditDue,
      pendingCredit: p.pendingCredit,
      transferredAt: p.transferredAt,
      reversal: p.reversal,
      marketExit: p.marketExit,
      result: p.result,
      lossRisk: p.lossRisk,
      revision: p.revision
    })
    return p
  }
  return {
    config,
    all,
    find,
    settings(patch, rev) {
      return control((c) => {
        for (const [k, v] of Object.entries(patch)) {
          if (k === 'route') need(['STEAM', 'ALFASKIN'].includes(v))
          else if (k === 'allowLoss')
            need(
              typeof v === 'boolean' && (!v || (positive(c.loss) && c.loss <= c.daily)),
              'Задайте допустимый убыток и дневной предел.'
            )
          else {
            const f = Object.hasOwn(fields, k) && fields[k]
            need(f && Number.isSafeInteger(v) && v >= f[2] && v <= f[3], 'Проверьте диапазон значения.')
          }
          if (k === 'fee') c.changedFee = false
          if (k === 'route' && c.route && c.route !== v) c.fee = null
          c[k] = v
          if (['loss', 'daily'].includes(k)) c.allowLoss = false
        }
        const t = totals(all(), c, now())
        need(
          t.live.every((p) => p.lot.source === c.route),
          'Закройте позиции до смены способа торговли.'
        )
        c.mode = 'stop'
      }, rev)
    },
    stop(pause = false) {
      return control((c) => {
        c.mode = pause && c.mode !== 'stop' ? 'pause' : 'stop'
      })
    },
    activate(account, rev) {
      return control((c) => {
        validate(c)
        need(
          /^[1-9]\d{14,19}$/.test(account) && (!c.account || c.account === account),
          'Счёт отличается от привязанного.'
        )
        c.account = account
        c.mode = 'run'
        c.enabledAt = now()
      }, rev)
    },
    reserve({ c, lot, quote, cash, prior, custom }) {
      return atomic(() => {
        const live = config()
        need(
          live.revision === c.revision && live.account === c.account && !!live.account && quote.pass,
          'Условия изменились.'
        )
        need(
          positive(lot.price) && lot.price + live.buyCost === quote.cost,
          'Сумма резерва не соответствует покупке.'
        )
        permit(live, all(), lot, quote.cost, cash, now())
        const p = {
          v: 0,
          custom,
          account: c.account,
          revision: c.revision,
          created: now(),
          lot,
          prior,
          reserve: quote.cost,
          cap: lot.price,
          entry: c.buyCost,
          ask: quote.gross,
          expected: quote.diff,
          fee: c.fee,
          cashBefore: cash,
          walletBase: cash - walletNet(all()),
          forecast: quote,
          state: 'buy',
          pending: 'buy',
          unknown: true,
          lossRisk: 0
        }
        return write(p, {}, 'intent.buy')
      })
    },
    intent(p, kind, price, c, loss, marketExit, cash) {
      return atomic(() => {
        const active = config()
        need(
          ['list', 'price'].includes(kind) &&
            active.revision === c.revision &&
            active.mode !== 'stop' &&
            active.account === p.account,
          'Торговля остановлена.'
        )
        need(
          p.asset &&
            positive(p.paid) &&
            !p.pending &&
            !p.unknown &&
            (kind === 'list' ? p.state === 'held' && !p.listing : p.state === 'listed' && !!p.listing),
          'Нет подтверждённого предмета.'
        )
        if (kind === 'list' && p.lot.source === 'STEAM')
          need(
            p.steamTrade &&
              p.asset === p.proof &&
              positive(p.receivedAt) &&
              p.unlockAt >= p.receivedAt + 7 * 86400000 &&
              now() >= p.unlockAt,
            'Не подтверждено окончание защиты Steam.'
          )
        const t = totals(all(), active, now())
        need(
          !loss ||
            (active.allowLoss &&
              loss <= active.loss &&
              t.loss + t.exposedLoss - p.lossRisk + loss <= active.daily),
          'Предел убытка.'
        )
        return write(
          p,
          {
            revision: c.revision,
            proposed: price,
            marketExit,
            ...(kind === 'list' ? { saleBase: cash - walletNet(all()), listRequestedAt: now() } : {}),
            pending: kind,
            unknown: true,
            lossRisk: Math.max(p.lossRisk, loss),
            requested: now(),
            exitCost: c.sellCost,
            fee: c.fee,
            proposedLoss: loss
          },
          'intent.' + kind
        )
      })
    },
    update(p, delta, kind = 'sync') {
      return atomic(() => {
        need(open(p) && config().account === p.account)
        if (kind === 'credit' && delta.changedFee) {
          const c = config()
          c.mode = 'stop'
          c.changedFee = true
          c.fee = null
          c.revision++
          db.prepare('UPDATE trade_control SET body=? WHERE singleton=1').run(encode(c))
          event(p, 'fee.changed', { revision: c.revision })
        }
        return write(p, delta, kind)
      })
    }
  }
}
