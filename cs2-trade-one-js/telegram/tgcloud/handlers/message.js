import { api } from 'sdk'
import { owner } from '../lib/owner.js'
import { action, allowed } from '../lib/chat.js'
import { connect, claim } from '../lib/platform.js'
export default async function handle(message, ctx) {
  if (
    message?.forward_origin ||
    message?.forward_date ||
    message?.is_automatic_forward ||
    !allowed(owner, message?.from, message?.chat) ||
    typeof message.text !== 'string'
  )
    return
  const app = connect()
  if (!(await claim(app.db, ctx, 'm', message.message_id))) return
  const body = await action(app, message.text, 'message')
  if (body) await api.sendMessage({ chat_id: message.chat.id, ...body })
}
