import { Socket } from 'node:net'
import { syncBuiltinESMExports } from 'node:module'
import dgram from 'node:dgram'
const blocked = () => {
  throw Error('Внешняя сеть отключена для тестов')
}
const connect = Socket.prototype.connect
Socket.prototype.connect = function (...args) {
  const dst = Array.isArray(args[0]) ? args[0][0] : args[0]
  const host = typeof dst === 'object' ? dst.host : args[1]
  if (host !== '127.0.0.1' && !dst?.path) blocked()
  return connect.apply(this, args)
}
dgram.createSocket = blocked
syncBuiltinESMExports()
const local = globalThis.fetch
globalThis.fetch = (url, opts) => (new URL(url).hostname === '127.0.0.1' ? local(url, opts) : blocked())
