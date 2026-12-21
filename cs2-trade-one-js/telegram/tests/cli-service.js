// Загружается только в изолированных тестовых subprocess. Любой сокет заблокирован.
import './offline.js'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
const previous = existsSync('mock.json') ? JSON.parse(readFileSync('mock.json')) : null
const reply = (result) => Response.json({ ok: true, result })
globalThis.fetch = async (url, options) => {
  const { pathname } = new URL(url)
  if (pathname.endsWith('/capabilities')) return reply({})
  if (!pathname.includes('/app7/manage/')) throw Error('Постороннее приложение')
  const op = pathname.split('/').pop()
  if (op === 'get')
    return reply({
      revision: previous ? 18 : 17,
      canonical_modules: previous?.changed_sources || {},
      schedules: previous?.schedules || {}
    })
  if (op === 'webhook') return reply({ in_sync: true })
  if (op === 'tasks')
    return reply({
      in_sync: true,
      queue: { pending: 0, running: 0 },
      schedules: previous
        ? {
            'market-scan': {
              ...previous.schedules['market-scan'],
              next_run: Math.floor(Date.now() / 1000) + 300
            }
          }
        : {}
    })
  if (op === 'deploy' && options.method === 'POST' && !previous) {
    const payload = JSON.parse(options.body)
    writeFileSync('mock.json', JSON.stringify(payload), { flag: 'wx' })
    return reply({
      revision: 18,
      canonical_modules: payload.changed_sources,
      schedules: payload.schedules
    })
  }
  throw Error('Метод не поддерживается локальным имитатором')
}
