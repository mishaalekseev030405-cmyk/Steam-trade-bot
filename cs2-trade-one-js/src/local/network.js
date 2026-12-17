import { reader, market } from '../market/public.js'
export function publicSource() {
  return market(
    reader({
      fetcher: fetch,
      clock: Date.now,
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    })
  )
}
