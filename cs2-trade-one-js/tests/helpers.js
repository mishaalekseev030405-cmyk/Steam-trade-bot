import { createApp, initial, memory } from '../src/application/app.js'
import { demo } from '../src/market/demo.js'
export const identity = { user: 'test', chat: 'test', kind: 'private' }
export function rig({ source = demo, store = memory(initial()), live = demo } = {}) {
  let t = Date.UTC(2026, 11, 17, 9),
    seq = 0
  const get = () => store.get()
  const b = () => get()[get().source]
  const app = createApp({
    store,
    clock: () => t,
    owner: 'test',
    sources: { demo: source, market: live }
  })
  const event = (type, value, extra = {}) => ({
    ...identity,
    type,
    id: 'evt-' + ++seq + '-' + get().rev,
    args: { rev: get().rev, value },
    ...extra
  })
  const go = (...args) => app.action(event(...args))
  const edit = async (k, v) => {
    await go('home')
    await go('to:settings')
    await go('edit:' + k)
    await go('submit', v)
  }
  const prepare = async () => {
    await go('sample')
    await go('buy:1001')
  }
  const buy = async () => {
    await prepare()
    return go('confirm')
  }
  const tick = () => app.run(get().job)
  return {
    app,
    get,
    store,
    b,
    go,
    add: (ms) => {
      t += ms
    },
    tick,
    event,
    prepare,
    buy,
    edit
  }
}
