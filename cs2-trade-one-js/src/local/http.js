import { styles } from '../../ui/assets.js'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { createApp } from '../application/app.js'
import { database } from './storage.js'
import { publicSource } from './network.js'
import { demo } from '../market/demo.js'
const owner = 'local-private-owner'
const assets = new Map([
  ['/panel.js', ['panel.js', 'text/javascript']],
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']]
])
export async function serve({ dir, port = 4173, file, live = publicSource() }) {
  const store = database(dir, file)
  const app = createApp({ owner, store, clock: Date.now, sources: { demo, market: live } })
  let url, task
  const server = createServer(async (req, res) => {
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, {
        'Content-Type': type + '; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
          "default-src 'self'; font-src data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Referrer-Policy': 'no-referrer'
      })
      res.end(typeof body === 'string' ? body : JSON.stringify(body))
    }
    try {
      const h = req.headers
      if (
        'http://' + h.host !== url ||
        (h.origin && h.origin !== url) ||
        (h['sec-fetch-site'] === 'cross-site' && req.url !== '/')
      )
        return send(403, {})
      if (req.method === 'GET') {
        if (req.url === '/state') return send(200, app.view())
        if (assets.has(req.url)) {
          const [name, type] = assets.get(req.url)
          return send(
            200,
            name === 'style.css'
              ? styles()
              : readFileSync(new URL('../../ui/' + name, import.meta.url), 'utf8'),
            type
          )
        }
      }
      if (req.method !== 'POST' || req.url !== '/action') return send(404, {})
      if (h.origin !== url || h['x-trade-local'] !== '1' || h['content-type'] !== 'application/json')
        return send(403, {})
      let raw = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        raw += chunk
        if (raw.length > 4096) return send(413, {})
      }
      let body
      try {
        body = JSON.parse(raw)
      } catch {
        return send(400, {})
      }
      if (!body || Object.keys(body).some((k) => !['type', 'id', 'args'].includes(k)))
        return send(403, {})
      const result = await app.action({ ...body, user: owner, chat: owner, kind: 'private' })
      return send(result.denied ? 403 : 200, result)
    } catch {
      send(500, { text: 'Не удалось завершить действие. Обновите страницу.' })
    }
  })
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', resolve)
    })
  } catch (e) {
    store.close()
    throw e
  }
  url = 'http://127.0.0.1:' + server.address().port
  const timer = setInterval(() => {
    if (task) return
    const job = store.get().job
    if (job && Date.now() >= job.due)
      task = app
        .run(job)
        .catch(() => console.error('Не удалось завершить проверку'))
        .finally(() => {
          task = null
        })
  }, 1000)
  return {
    url,
    async close() {
      clearInterval(timer)
      await new Promise((resolve) => server.close(resolve))
      await task
      store.close()
    }
  }
}
