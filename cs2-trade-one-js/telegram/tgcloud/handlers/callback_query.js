import { api } from 'sdk'
import { owner } from '../lib/owner.js'
import { action, allowed } from '../lib/chat.js'
import { connect, claim } from '../lib/platform.js'
export default async function handle(q, ctx) {
  if (
    q?.message?.forward_origin ||
    q?.message?.forward_date ||
    q?.message?.is_automatic_forward ||
    !allowed(owner, q?.from, q?.message?.chat) ||
    typeof q.data !== 'string'
  )
    return
  const app = connect()
  if (!(await claim(app.db, ctx, 'q', q.id))) return
  try {
    await api.answerCallbackQuery({ callback_query_id: q.id })
  } catch {}
  const body = await action(app, q.data, 'button')
  try {
    await api.editMessageText({ chat_id: q.message.chat.id, message_id: q.message.message_id, ...body })
  } catch (e) {
    if (!/not modified/i.test(String(e.description || e.message))) throw e
  }
}
