import { Socket } from 'node:net'
function offline() {
  throw Error('Сеть отключена в автоматических проверках')
}
globalThis.fetch = offline
Socket.prototype.connect = offline
