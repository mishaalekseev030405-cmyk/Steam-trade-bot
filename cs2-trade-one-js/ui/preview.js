import { startPanel } from './panel.js'
import { initial, memory, createApp } from '../src/application/app.js'
import { demo } from '../src/market/demo.js'
const owner = 'preview',
  store = memory(initial())
const app = createApp({ owner, store, clock: Date.now, sources: { demo } })
startPanel({
  read: () => app.view(),
  act: (e) => app.action({ ...e, user: owner, chat: owner, kind: 'private' }),
  offline: true
})
setInterval(() => {
  const job = store.get().job
  if (job) app.run(job)
}, 1000)
