export const rootFiles = [
  'package.json',
  'package-lock.json',
  '.nvmrc',
  '.npmrc',
  '.gitignore',
  'START_RU.txt',
  'TEST_REPORT_RU.md',
  'TELEGRAM_NEXT_RU.md',
  'PROGRESS.md',
  'PREVIEW.html',
  'README.md'
]
export const folders = ['src', 'tests', 'fixtures', 'ui', 'docs', 'scripts']
export function include(name) {
  if (rootFiles.includes(name)) return true
  if (!folders.includes(name.split('/')[0]) || name.includes('..') || name.includes('\\')) return false
  if (/(?:^|\/)(?:\.|node_modules|data\/|cache\/|logs\/)|secret|credential|token|password/i.test(name))
    return false
  return (
    /^(src|tests|fixtures|scripts)\/[\w./-]+\.js$/.test(name) ||
    /^ui\/(?:[\w.-]+\.(?:js|html|css)|fonts\/(?:OFL\.txt|manrope-(latin|cyrillic)-wght-normal\.woff2))$/.test(
      name
    ) ||
    /^docs\/(?:[\w.-]+\.md|screenshots\/[\w-]+\.png)$/.test(name)
  )
}
export function validateCode(name, body) {
  const reject = (reason) => {
    throw Error(name + ' • ' + reason)
  }
  if (
    /api\.telegram|tgcloud|botfather|telegraf|grammy|node-telegram|steamcommunity|\/api\/v2\/(buy|sale|add-|set-|mass-|change-|delete-|trade|money|withdraw)|\bwebhook\b/i.test(
      body
    )
  )
    reject('Запрещённая интеграция')
  if (
    /node:(https|net|tls|http2|dgram|child_process)|XMLHttpRequest|new WebSocket|import\s*\(|eval\s*\(/.test(
      body
    )
  )
    reject('Обход адаптера')
  if (
    /^src\/(core|application)\//.test(name) &&
    /\b(node:|process|window|document|fetch|localStorage|globalThis|setTimeout|setInterval|Date\.now)/.test(
      body
    )
  )
    reject('Нарушена переносимость')
  if (
    !['src/local/network.js', 'ui/app.js'].includes(name) &&
    /\bfetch\b/.test(body.replaceAll('sec-fetch-site', ''))
  )
    reject('Прямой доступ к сети')
  if (name !== 'src/market/public.js' && /https:\/\//.test(body)) reject('Внешний адрес')
  for (const [, dep] of body.matchAll(/(?:from\s+|import\s*)['"]([^'"]+)['"]/g)) {
    if (!dep.startsWith('.') && !dep.startsWith('node:')) reject('Сторонний импорт ' + dep)
  }
}
