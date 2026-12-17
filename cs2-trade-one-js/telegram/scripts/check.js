import { readFileSync, readdirSync, lstatSync } from 'node:fs'
import { posix } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm'
import assert from 'node:assert/strict'
import { modules } from '../owner.js'
const read = (p) => readFileSync('tgcloud/' + p, 'utf8')
const config = JSON.parse(readFileSync('tgcloud.jsonc', 'utf8'))
assert.deepEqual(config, { schedules: { 'market-scan': { task: 'scan', cron: '*/5 * * * *' } } })
assert.match(read('lib/owner.js'), /^export const owner = (?:''|"")\s*$/)
const paths = readdirSync('tgcloud', { recursive: true })
for (const path of paths) {
  const stat = lstatSync('tgcloud/' + path)
  assert.ok(!stat.isSymbolicLink())
  if (!stat.isDirectory()) assert.ok(modules.includes(path.replaceAll('\\', '/')), path)
}
for (const file of modules) {
  const src = read(file)
  assert.doesNotMatch(
    src,
    /\b(?:require|process|Buffer|global|setInterval|setTimeout|fetchSync|Deno|Bun|window|document|localStorage|eval|WebSocket|Function|XMLHttpRequest|navigator|import\s*\()\b/
  )
  assert.doesNotMatch(
    src,
    /node:|<html|\.sqlite|api\.telegram\.org|console\.|\.env\b|steamcommunity\.com/i
  )
  if (!file.startsWith('handlers/'))
    assert.doesNotMatch(src, /\bapi\.|sendMessage|editMessage|answerCallbackQuery/)
  for (const url of src.matchAll(/https?:\/\/[^'"\s]+/g)) {
    assert.ok(['https://market.csgo.com/api/', 'https://market.csgo.com/ru/'].includes(url[0]))
  }
  const p = spawnSync(process.execPath, ['--check', 'tgcloud/' + file], { encoding: 'utf8' })
  assert.equal(p.status, 0, p.stderr)
}

async function probe(id, historical = false) {
  const ctx = createContext({}, { codeGeneration: { strings: false, wasm: false } })
  const mem = new Map(),
    outputs = [],
    q = []
  const clone = (x) => JSON.parse(JSON.stringify(x))
  const kv = {
    get: async (k) => clone(mem.get(k) ?? null),
    set: async (k, v) => {
      assert.ok(Buffer.byteLength(JSON.stringify(v)) < 64000)
      mem.set(k, clone(v))
      return true
    },
    add: async (k, v) => !mem.has(k) && kv.set(k, v),
    compareAndSwap: async (k, a, b) => ({
      ok: JSON.stringify(mem.get(k)) === JSON.stringify(a) && (await kv.set(k, b))
    })
  }
  const sdk = {
    kv,
    api: {
      sendMessage: (m) => outputs.push(m),
      answerCallbackQuery: () => {},
      editMessageText: (m) => outputs.push(m)
    },
    tasks: {
      enqueue: (name, input) => {
        assert.equal(name, 'scan')
        q.push(clone(input))
      }
    },
    fetch: async (url) => {
      const time = Math.floor(Date.now() / 1000) - 1
      const data = {
        'full-export/RUB': {
          success: true,
          currency: 'RUB',
          time,
          format: ['price', 'id', 'market_hash_name', 'classid', 'instanceid'],
          items: ['12345678901234.json']
        },
        'full-export/12345678901234': [[30000, 25, 'Prisma Case', 10, 0]],
        'v2/prices/orders/RUB': {
          success: true,
          time,
          currency: 'RUB',
          items: [{ market_hash_name: 'Prisma Case', price: 400, volume: 2 }]
        },
        'v2/full-history/all': { history: { 'Prisma Case': 39 } },
        'v2/full-history/39': {
          time,
          data: {
            id: 39,
            sales7d: { RUB: 27 },
            format: ['timestamp', 'price_rub', 'price_usd', 'price_eur', 'phase'],
            history: historical
              ? Array.from({ length: 27 }, (_, i) => [time - i * 18000, 420, 4, 4, ''])
              : []
          }
        }
      }[url.split('/api/')[1].slice(0, -5)]
      assert.ok(data)
      return { ok: true, url, json: async () => data }
    }
  }
  const sources = {
    sdk: new SyntheticModule(
      Object.keys(sdk),
      function () {
        for (const [k, v] of Object.entries(sdk)) this.setExport(k, v)
      },
      { context: ctx }
    )
  }
  for (const path of modules) {
    const code = id && path === 'lib/owner.js' ? 'export const owner = "7"' : read(path)
    sources[path] = new SourceTextModule(code, { context: ctx, identifier: path })
  }
  async function link(specifier, ref) {
    if (specifier === 'sdk') return sources.sdk
    assert.match(specifier, /^\.\.?\/[a-z_/.]+\.js$/)
    const path = posix.join(posix.dirname(ref.identifier), specifier)
    assert.ok(modules.includes(path))
    return sources[path]
  }
  const handlers = []
  for (const file of ['handlers/message.js', 'handlers/callback_query.js', 'tasks/scan.js']) {
    const mod = sources[file]
    await mod.link(link)
    await mod.evaluate()
    handlers.push(mod.namespace.default)
  }
  const [message, callback, scan] = handlers
  const m = { chat: { type: 'private', id: 7 }, from: { id: 7 }, text: '/start', message_id: 4 }
  await scan({})
  await message(m)
  if (id) {
    assert.equal(q.length, 1)
    let n = 0
    while (q.length) {
      assert.ok(n++ < 10)
      await scan(q.shift())
    }
    assert.equal(outputs.length, 1)
    await callback({ from: m.from, id: '50', message: m, data: historical ? 'history' : 'raw' })
    const choice = outputs[1].reply_markup.inline_keyboard[0][0]
    assert.match(choice.text, /Prisma Case/)
    if (historical) {
      await callback({ from: m.from, id: '51', message: m, data: choice.callback_data })
      assert.match(outputs[2].text, /Покупатель не подтверждён/)
      assert.match(outputs[2].text, /59,10 ₽/)
    }
  } else {
    await callback({ from: m.from, id: '50', message: m, data: historical ? 'history' : 'raw' })
    assert.equal(outputs.length + mem.size + q.length, 0)
  }
}
await probe(false)
await probe(true)
await probe(true, true)
console.log(
  'Проверено ' +
    modules.length +
    ' модулей V8. Импорт только sdk и локальных .js. Три запуска с имитатором SDK. Расписание */5, static отсутствует.'
)
