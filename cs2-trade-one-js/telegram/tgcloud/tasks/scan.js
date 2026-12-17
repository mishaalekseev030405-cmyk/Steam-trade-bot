import { owner } from '../lib/owner.js'
import { validOwner } from '../lib/chat.js'
import { connect } from '../lib/platform.js'
export default async function scan(input, ctx) {
  if (!validOwner(owner)) return
  const schedule = ctx?.task?.schedule
  if (schedule && (schedule.name !== 'market-scan' || !Number.isSafeInteger(schedule.time))) return
  await connect().worker.run(input || {}, schedule ? schedule.time * 1000 : 0)
}
