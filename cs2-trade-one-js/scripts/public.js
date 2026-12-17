import { publicSource } from '../src/local/network.js'
const source = publicSource()
console.log('Чтение без авторизации', new Date().toISOString())
console.log('Названий в каталоге', (await source.catalog()).length)
const result = await source.read(
  [
    'Prisma Case',
    'Clutch Case',
    'Sawed-Off | Snake Camo (Field-Tested)',
    'P250 | Muertos (Field-Tested)'
  ],
  {}
)
console.log('Разновидностей с данными о заявках', result.quotes.filter((x) => x.bid).length)
console.log(
  'Лотов в части',
  result.lots.length,
  'из них с точным совпадением заявки',
  result.lots.filter((q) => q.bid && q.bidName === q.name && q.bidKey === q.key).length
)
console.log('Время котировок', new Date(result.updated).toISOString(), result.issues)
console.table(result.analytics)
if (!result.analytics.some((a) => a.sales != null) || !result.quotes.length) process.exitCode = 1
