import { samples } from '../../fixtures/snapshots.js'
export const names = samples.map((x) => x[0])
export const demo = {
  async catalog() {
    return names
  },
  async read(list, { now, frame = 0, fault = false }) {
    if (fault) throw Error('Учебный сбой • источник недоступен')
    const lots = [],
      quotes = [],
      issues = [],
      analytics = []
    for (const name of list) {
      const i = names.indexOf(name)
      if (i < 0 || (i === 19 && frame === 0)) {
        issues.push(i < 0 ? 'Названия нет в снимке' : 'Ошибка API у предмета')
        continue
      }
      const [, price, base, sales] = samples[i]
      const bid = i === 0 ? [base, 38500, 0, 25000][frame] : i === 16 && frame === 1 ? 0 : base
      const key = 900 + i + '_0',
        stamp = now - 12000
      const quote = {
        name,
        key,
        bidName: name,
        bidKey: key,
        currency: 'RUB',
        bid,
        bidAt: stamp,
        tradableAt: i === 24 ? now + 3600000 : null
      }
      quotes.push(quote)
      if ((i === 0 && frame === 3) || (i === 4 && frame === 2)) continue
      lots.push({
        ...quote,
        id: String(1001 + i),
        price: i === 0 && frame === 1 ? 28000 : price,
        sales,
        at: stamp - (i === 15 ? 360000 : 0),
        statsAt: now - (i === 17 ? 14400000 : 360000)
      })
    }
    return {
      lots,
      quotes,
      issues,
      analytics,
      updated: now - 12000,
      checked: list.length - issues.length
    }
  }
}
