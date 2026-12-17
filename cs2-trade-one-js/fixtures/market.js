export const book = {
  'v2/full-history/all': { history: { 'Prisma Case': 39, 'Clutch Case': 12 } },
  'v2/full-history/39': {
    time: 100,
    data: { id: 39, sales7d: { RUB: 43 }, history: [[75, 45.4, 0.2, 0.1]] }
  },
  'v2/prices/class_instance/RUB': {
    success: true,
    time: 123,
    currency: 'RUB',
    items: {
      '15_0': { price: '245.99', buy_order: 400.1, market_hash_name: 'Prisma Case' },
      '16_0': { price: '10', buy_order: 500, market_hash_name: 'Prisma Case' }
    }
  },
  'full-export/RUB': {
    success: true,
    time: 121,
    currency: 'RUB',
    format: ['id', 'price', 'market_hash_name', 'classid', 'instanceid', 'real_instance'],
    items: ['12345678901234.json']
  },
  'full-export/12345678901234': [
    [23, 30000, 'Prisma Case', 15, 0, 0],
    [24, 19000, 'Clutch Case', 19, 0, 0]
  ]
}
export const protectedResponse = {
  success: true,
  currency: 'RUB',
  data: {
    'Prisma Case': [
      { id: 1234, price: '12000', class: 2345, instance: 0, source: 'STEAM', extra: { phase: '' } }
    ]
  }
}
