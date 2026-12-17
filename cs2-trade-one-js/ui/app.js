import { startPanel } from './panel.js'
async function call(path, body) {
  const res = await fetch(
    path,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Trade-Local': '1' },
          body: JSON.stringify(body)
        }
      : {}
  )
  if (!res.ok) throw Error('HTTP ' + res.status)
  return res.json()
}
startPanel({ read: () => call('/state'), act: (e) => call('/action', e) })
