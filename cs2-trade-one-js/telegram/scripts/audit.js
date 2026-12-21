import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { snapshotKey } from '../tgcloud/lib/market.js'

// Позиции нужны для оценки объёма обхода. Полноту доказывает набор файлов
// одной версии. Перестановка позиций этого набора не меняет.
export class Audit {
  positions = new Set()
  maps = new Map()
  checked = new Set()
  priced = new Set()
  variants = new Set()
  read(m, file) {
    const pos = m.items.indexOf(file)
    assert.ok(pos >= 0, 'Файл отсутствует в манифесте')
    const key = snapshotKey(m)
    if (!this.maps.has(key))
      this.maps.set(key, {
        time: new Date(m.time * 1000).toISOString(),
        version: m.version ?? null,
        revision: m.revision ?? null,
        manifestSHA256: createHash('sha256').update(key).digest('hex'),
        total: m.items.length,
        read: new Set()
      })
    this.positions.add(pos + 1)
    this.maps.get(key).read.add(file)
  }
  assess({ name, key, diff }) {
    this.checked.add(name)
    this.variants.add(name + '\n' + key)
    if (Number.isSafeInteger(diff)) this.priced.add(name)
  }
  report() {
    const snapshots = [...this.maps.values()].map(({ read, ...x }) => ({
      ...x,
      files: [...read].sort(),
      complete: read.size === x.total
    }))
    return {
      positions: this.positions.size,
      checkedNames: this.checked.size,
      pricedNames: this.priced.size,
      uniqueVariants: this.variants.size,
      completeSnapshots: snapshots.filter((s) => s.complete).length,
      snapshots
    }
  }
}
