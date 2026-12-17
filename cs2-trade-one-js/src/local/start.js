import { fileURLToPath } from 'node:url'
import { serve } from './http.js'
const dir = fileURLToPath(new URL('../../data/', import.meta.url))
try {
  const server = await serve({ dir, file: process.argv[2] })
  console.log(
    'CS2 Trade One • локальная панель ' + server.url + '\nОстановить панель и расписание — Ctrl+C'
  )
  const stop = async () => {
    await server.close()
    process.exit(0)
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
} catch (e) {
  console.error(
    e.code === 'EADDRINUSE'
      ? 'Порт 4173 занят. Проверьте уже запущенную панель.'
      : 'Не удалось открыть базу. Проверьте имя файла, целостность и другой запущенный экземпляр.'
  )
  process.exitCode = 1
}
