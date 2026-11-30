import { describe, expect, it } from 'vitest'
import { bandKey, dateInterval, dayNumber, type FuzzyDate } from './fuzzyDate'
import { checkNewRelation, computeLayout, type LayoutMemory, relationsBrokenByDateChange } from './layout'
import type { OrderRelation } from './types'

let seq = 0
function mem(id: string, date: FuzzyDate, posKey: number | null = null, extra: Partial<LayoutMemory['placement']> = {}): LayoutMemory {
  seq++
  return {
    id,
    date,
    placement: { posKey, tieOrder: 0, locked: false, ...extra },
    createdAt: `2026-01-01T00:00:${String(seq).padStart(2, '0')}.000Z`,
  }
}
function rel(id: string, aId: string, bId: string, type: 'before' | 'same' = 'before'): OrderRelation {
  seq++
  return { id, aId, bId, type, createdAt: `2026-02-01T00:00:${String(seq).padStart(2, '0')}.000Z` }
}
const day = (y: number, m: number, d: number): FuzzyDate => ({ start: { p: 'day', y, m, d } })
const month = (y: number, m: number): FuzzyDate => ({ start: { p: 'month', y, m } })
const spring = (y: number): FuzzyDate => ({ start: { p: 'season', y, s: 'spring' } })
const year = (y: number): FuzzyDate => ({ start: { p: 'year', y } })

describe('computeLayout：日付精度の異なる記録を自然に並べる', () => {
  it('日・月・季節・年を位置順に並べる', () => {
    const ms = [
      mem('year', year(2024)), // 7月頃
      mem('apr12', day(2024, 4, 12)),
      mem('spring', spring(2024)), // 4月中旬頃
      mem('may', month(2024, 5)),
      mem('jan', day(2024, 1, 3)),
    ]
    const { order } = computeLayout(ms, [])
    expect(order).toEqual(['jan', 'apr12', 'spring', 'may', 'year'])
  })

  it('手動位置（posKey）で期間内の位置を調整できるが、日付は変わらない', () => {
    const springMem = mem('spring', spring(2024), dayNumber(2024, 3, 5)) // 春の初め
    const ms = [mem('mar20', day(2024, 3, 20)), springMem]
    const { order, items } = computeLayout(ms, [])
    expect(order).toEqual(['spring', 'mar20'])
    expect(items.get('spring')!.interval).toEqual(dateInterval(spring(2024)))
    expect(springMem.date).toEqual(spring(2024))
  })

  it('日付の範囲外にある posKey は範囲内に収める', () => {
    const ms = [mem('a', month(2024, 4), dayNumber(2023, 1, 1))]
    const { items } = computeLayout(ms, [])
    expect(items.get('a')!.key).toBe(dayNumber(2024, 4, 1))
  })

  it('同じ位置の記録は tieOrder の順', () => {
    const ms = [mem('x', day(2024, 4, 12), null, { tieOrder: 2 }), mem('y', day(2024, 4, 12), null, { tieOrder: 1 })]
    expect(computeLayout(ms, []).order).toEqual(['y', 'x'])
  })
})

describe('computeLayout：前後関係', () => {
  it('日付が不明確な記録どうしの順番を指定できる', () => {
    const ms = [mem('a', spring(2024)), mem('b', spring(2024))]
    expect(computeLayout(ms, []).order).toEqual(['a', 'b'])
    expect(computeLayout(ms, [rel('r1', 'b', 'a')]).order).toEqual(['b', 'a'])
  })

  it('正確な日付の記録はなるべく動かさず、曖昧な方を動かす', () => {
    // 年だけ分かる記録Bを、4月1日の記録Aより前にする
    const ms = [mem('a', day(2024, 4, 1)), mem('mid', day(2024, 5, 10)), mem('b', year(2024))]
    const { order, items } = computeLayout(ms, [rel('r', 'b', 'a')])
    expect(order).toEqual(['b', 'a', 'mid'])
    // A は4月1日の範囲から出ない
    const a = items.get('a')!
    expect(a.key).toBeGreaterThanOrEqual(dayNumber(2024, 4, 1))
    expect(a.key).toBeLessThan(dayNumber(2024, 4, 2))
  })

  it('連鎖した関係（A<B<C）を守る', () => {
    const ms = [mem('a', year(2024)), mem('b', year(2024)), mem('c', year(2024))]
    const { order } = computeLayout(ms, [rel('r1', 'c', 'b'), rel('r2', 'b', 'a')])
    expect(order).toEqual(['c', 'b', 'a'])
  })

  it('同時期の記録は同じ位置に隣り合って並ぶ', () => {
    const ms = [mem('d', month(2024, 4)), mem('x', day(2024, 4, 20)), mem('e', day(2024, 4, 5))]
    const { order, items } = computeLayout(ms, [rel('s', 'd', 'e', 'same')])
    expect(items.get('d')!.key).toBe(items.get('e')!.key)
    expect(Math.abs(order.indexOf('d') - order.indexOf('e'))).toBe(1)
    expect(items.get('d')!.unitMembers.sort()).toEqual(['d', 'e'])
  })

  it('循環する関係・日付上ありえない関係は適用しない', () => {
    const ms = [mem('a', year(2024)), mem('b', year(2024)), mem('late', year(2025))]
    const result = computeLayout(ms, [rel('r1', 'a', 'b'), rel('r2', 'b', 'a'), rel('r3', 'late', 'a')])
    expect(result.invalidRelationIds).toEqual(new Set(['r2', 'r3']))
    expect(result.order).toEqual(['a', 'b', 'late'])
  })

  it('範囲が重ならない同時期は適用しない', () => {
    const ms = [mem('a', month(2024, 1)), mem('b', month(2024, 6))]
    expect(computeLayout(ms, [rel('s', 'a', 'b', 'same')]).invalidRelationIds.has('s')).toBe(true)
  })

  it('checkNewRelation は理由付きで拒否する', () => {
    const ms = [mem('a', month(2024, 4)), mem('b', year(2025))]
    const res = checkNewRelation(ms, [], { aId: 'b', bId: 'a', type: 'before' })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.reason).toContain('日付')
    expect(checkNewRelation(ms, [], { aId: 'a', bId: 'b', type: 'before' }).ok).toBe(true)
    expect(checkNewRelation(ms, [rel('x', 'a', 'b')], { aId: 'a', bId: 'b', type: 'before' }).ok).toBe(false)
  })

  it('日付変更で成り立たなくなる関係を検出する', () => {
    const ms = [mem('a', year(2024)), mem('b', year(2024))]
    const relations = [rel('r', 'a', 'b')]
    expect(relationsBrokenByDateChange(ms, relations, 'a', year(2023))).toEqual([])
    expect(relationsBrokenByDateChange(ms, relations, 'a', year(2025)).map((r) => r.id)).toEqual(['r'])
  })

  it('ロック中の記録は関係の調整でなるべく動かない', () => {
    const lockedKey = dayNumber(2024, 9, 1)
    const ms = [mem('a', year(2024), lockedKey, { locked: true }), mem('b', year(2024), dayNumber(2024, 3, 1))]
    // b を a より後に
    const { items } = computeLayout(ms, [rel('r', 'a', 'b')])
    expect(items.get('a')!.key).toBeCloseTo(lockedKey, 3)
    expect(items.get('b')!.key).toBeGreaterThanOrEqual(lockedKey)
  })
})

describe('冬の帯', () => {
  it('冬の記録は12月の記録の後、1月の記録の前', () => {
    const ms = [
      mem('jan', day(2025, 1, 1)),
      mem('winter', { start: { p: 'season', y: 2024, s: 'winter' } }),
      mem('dec', day(2024, 12, 31)),
      mem('decMonth', month(2024, 12), dayNumber(2025, 1, 1)), // 範囲外→12月末に収まる
    ]
    const { order, items } = computeLayout(ms, [])
    expect(order).toEqual(['dec', 'decMonth', 'winter', 'jan'])
    expect(items.get('winter')!.key).toBe(bandKey(2024))
    expect(items.get('decMonth')!.key).toBeLessThan(bandKey(2024))
  })
})
