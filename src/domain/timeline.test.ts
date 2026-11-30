import { describe, expect, it } from 'vitest'
import { dateInterval, dayNumber, type FuzzyDate } from './fuzzyDate'
import { computeFrames } from './groupFrames'
import { computeLayout, type LayoutMemory } from './layout'
import { computeSlots, placementsForDrop } from './reorder'
import { buildRows, type Row } from './timelineRows'
import type { Placement } from './types'

let seq = 0
function mem(id: string, date: FuzzyDate, posKey: number | null = null, tieOrder = 0): LayoutMemory {
  seq++
  return { id, date, placement: { posKey, tieOrder, locked: false }, createdAt: `2026-01-01T00:00:${String(seq).padStart(2, '0')}.000Z` }
}
const day = (y: number, m: number, d: number): FuzzyDate => ({ start: { p: 'day', y, m, d } })
const spring = (y: number): FuzzyDate => ({ start: { p: 'season', y, s: 'spring' } })
const winter = (y: number): FuzzyDate => ({ start: { p: 'season', y, s: 'winter' } })

function summarize(rows: Row[]): string[] {
  return rows.map((r) =>
    r.kind === 'item' ? r.id : r.kind === 'gap' ? `gap:${r.fromYear}-${r.toYear}` : `${r.kind}:${r.year}`,
  )
}

describe('buildRows', () => {
  it('年の見出し、冬の帯、記録のない年の畳み込み', () => {
    const ms = [
      mem('a', day(2015, 5, 1)),
      mem('b', day(2019, 4, 10)),
      mem('w', winter(2019)),
      mem('c', day(2020, 2, 1)),
      mem('d', day(2023, 1, 1)),
    ]
    const rows = buildRows(computeLayout(ms, []))
    expect(summarize(rows)).toEqual([
      'year:2015',
      'a',
      'gap:2016-2018',
      'year:2019',
      'b',
      'band:2019',
      'w',
      'year:2020',
      'c',
      'gap:2021-2022',
      'year:2023',
      'd',
    ])
  })

  it('月の目盛りは日付が細かい記録で月が変わる位置にだけ付く', () => {
    const ms = [mem('a', day(2024, 4, 1)), mem('b', day(2024, 4, 20)), mem('y', { start: { p: 'year', y: 2024 } }), mem('c', day(2024, 8, 1))]
    const items = buildRows(computeLayout(ms, [])).filter((r) => r.kind === 'item')
    expect(items.map((r) => (r.kind === 'item' ? r.monthTick : null))).toEqual([4, null, null, 8])
  })
})

describe('computeFrames', () => {
  const groups = [
    { id: 'high', frameMode: 'auto' as const, createdAt: '1' },
    { id: 'club', frameMode: 'auto' as const, createdAt: '2' },
    { id: 'trip', frameMode: 'auto' as const, createdAt: '3' },
  ]

  it('連続する記録だけを枠にし、離れた記録はラベルにする', () => {
    const ms = [mem('apr10', day(2024, 4, 10)), mem('apr15', day(2024, 4, 15)), mem('apr25', day(2024, 4, 25))]
    const rows = buildRows(computeLayout(ms, []))
    const membership = new Map([
      ['apr10', ['trip']],
      ['apr25', ['trip']],
    ])
    const { frames, labels } = computeFrames(rows, membership, groups)
    expect(frames).toEqual([])
    expect(labels.get('apr10')).toEqual(['trip'])
    expect(labels.get('apr25')).toEqual(['trip'])
  })

  it('入れ子は最大2重、交差する枠は描かずラベルにする', () => {
    const ms = ['a', 'b', 'c', 'd', 'e'].map((id, i) => mem(id, day(2024, 5, i + 1)))
    const rows = buildRows(computeLayout(ms, []))
    const membership = new Map([
      ['a', ['high']],
      ['b', ['high', 'club']],
      ['c', ['high', 'club', 'trip']],
      ['d', ['high', 'trip']],
      ['e', ['high']],
    ])
    const { frames, labels } = computeFrames(rows, membership, groups)
    expect(frames.map((f) => [f.groupIds.join(), f.start, f.end, f.depth])).toEqual([
      ['high', 0, 4, 0],
      ['club', 1, 2, 1],
    ])
    // trip（c-d）は club（b-c）と交差するのでラベル
    expect(labels.get('c')).toEqual(['trip'])
    expect(labels.get('d')).toEqual(['trip'])
  })

  it('「枠を優先」のグループが先に採用され、「ラベルのみ」は枠にならない', () => {
    const ms = ['a', 'b', 'c'].map((id, i) => mem(id, day(2024, 5, i + 1)))
    const rows = buildRows(computeLayout(ms, []))
    const membership = new Map([
      ['a', ['high']],
      ['b', ['high', 'club']],
      ['c', ['club']],
    ])
    const prefer = [
      { id: 'high', frameMode: 'auto' as const, createdAt: '1' },
      { id: 'club', frameMode: 'prefer' as const, createdAt: '2' },
    ]
    expect(computeFrames(rows, membership, prefer).frames.map((f) => f.groupIds[0])).toEqual(['club'])
    const labelOnly = [
      { id: 'high', frameMode: 'label' as const, createdAt: '1' },
      { id: 'club', frameMode: 'label' as const, createdAt: '2' },
    ]
    expect(computeFrames(rows, membership, labelOnly).frames).toEqual([])
  })

  it('3重目は描かない', () => {
    const ms = ['a', 'b', 'c', 'd'].map((id, i) => mem(id, day(2024, 5, i + 1)))
    const rows = buildRows(computeLayout(ms, []))
    const membership = new Map([
      ['a', ['high']],
      ['b', ['high', 'club']],
      ['c', ['high', 'club', 'trip']],
      ['d', ['high', 'club', 'trip']],
    ])
    const { frames } = computeFrames(rows, membership, groups)
    expect(Math.max(...frames.map((f) => f.depth))).toBeLessThanOrEqual(1)
  })
})

describe('並び替え（ドラッグ）', () => {
  function setup(ms: LayoutMemory[]) {
    const layout = computeLayout(ms, [])
    const rows = buildRows(layout)
    const placements = new Map<string, Placement>(ms.map((m) => [m.id, m.placement]))
    return { layout, rows, placements }
  }

  it('日付の範囲外のスロットは無効、範囲内は有効', () => {
    const ms = [mem('mar1', day(2024, 3, 1)), mem('may20', day(2024, 5, 20)), mem('aug', day(2024, 8, 1)), mem('s', spring(2024))]
    const { layout, rows } = setup(ms)
    const slots = computeSlots(rows, layout, 's')
    const between = (prev: string | null, next: string | null) => slots.find((x) => x.prevId === prev && x.nextId === next)!
    expect(between('mar1', 'may20').enabled).toBe(true)
    expect(between('may20', 'aug').enabled).toBe(true) // 5/20〜5/31 は春
    expect(between('aug', null).enabled).toBe(false)
  })

  it('ドロップしても日付は変わらず、表示位置だけが変わる', () => {
    const springMem = mem('s', spring(2024))
    const ms = [mem('mar1', day(2024, 3, 1)), mem('apr20', day(2024, 4, 20)), springMem]
    const { layout, rows, placements } = setup(ms)
    expect(layout.order).toEqual(['mar1', 's', 'apr20'])
    const slot = computeSlots(rows, layout, 's').find((x) => x.prevId === 'apr20')!
    const updates = placementsForDrop(layout, placements, 's', slot)
    expect(updates).toHaveLength(1)
    const next = ms.map((m) => {
      const u = updates.find((x) => x.id === m.id)
      return u ? { ...m, placement: u.placement } : m
    })
    const after = computeLayout(next, [])
    expect(after.order).toEqual(['mar1', 'apr20', 's'])
    expect(next.find((m) => m.id === 's')!.date).toEqual(spring(2024))
    expect(after.items.get('s')!.interval).toEqual(dateInterval(spring(2024)))
  })

  it('同じ日の記録の間にも入れられる（tieOrder を振り直す）', () => {
    const ms = [mem('a', day(2024, 4, 12)), mem('b', day(2024, 4, 12)), mem('x', { start: { p: 'month', y: 2024, m: 4 } })]
    const { layout, rows, placements } = setup(ms)
    const slot = computeSlots(rows, layout, 'x').find((s) => s.prevId === 'a' && s.nextId === 'b')!
    expect(slot.enabled).toBe(true)
    const updates = placementsForDrop(layout, placements, 'x', slot)
    const next = ms.map((m) => {
      const u = updates.find((x) => x.id === m.id)
      return u ? { ...m, placement: u.placement } : m
    })
    expect(computeLayout(next, []).order).toEqual(['a', 'x', 'b'])
    // 他の記録の日付・位置（posKey）は変わらない
    for (const u of updates.filter((u) => u.id !== 'x')) expect(u.placement.posKey).toBeNull()
  })

  it('冬の記録は帯の中、12月末、1月初めに動かせる', () => {
    const ms = [mem('dec', day(2024, 12, 10)), mem('w1', winter(2024)), mem('w2', winter(2024)), mem('jan', day(2025, 1, 20))]
    const { layout, rows, placements } = setup(ms)
    const slots = computeSlots(rows, layout, 'w2')
    const inBand = slots.find((s) => s.prevId === 'w1')!
    expect(inBand.enabled).toBe(true)
    const beforeBand = slots.find((s) => s.prevId === 'dec')!
    expect(beforeBand.enabled).toBe(true)
    const updates = placementsForDrop(layout, placements, 'w2', beforeBand)
    const next = ms.map((m) => {
      const u = updates.find((x) => x.id === m.id)
      return u ? { ...m, placement: u.placement } : m
    })
    const after = computeLayout(next, [])
    expect(after.order).toEqual(['dec', 'w2', 'w1', 'jan'])
    expect(after.items.get('w2')!.key).toBeLessThan(dayNumber(2025, 1, 1))
    expect(buildRows(after).map((r) => (r.kind === 'item' ? r.id : r.kind))).toEqual(['year', 'dec', 'w2', 'band', 'w1', 'year', 'jan'])
  })
})

describe('1つ上へ・下へ', () => {
  it('現在の位置のスロットを見つけ、隣の有効なスロットへ動かせる', async () => {
    const { currentSlotIndex } = await import('./reorder')
    const ms = [mem('a', day(2024, 4, 1)), mem('x', { start: { p: 'month', y: 2024, m: 4 } }), mem('b', day(2024, 4, 28)), mem('c', day(2024, 6, 1))]
    const layout = computeLayout(ms, [])
    const rows = buildRows(layout)
    const slots = computeSlots(rows, layout, 'x')
    const cur = currentSlotIndex(slots, rows, layout, 'x')
    expect(slots[cur].prevId).toBe('a')
    expect(slots[cur].nextId).toBe('b')
    const down = slots.slice(cur + 1).find((s) => s.enabled)!
    expect(down.prevId).toBe('b')
    expect(slots.find((s) => s.prevId === 'c')!.enabled).toBe(false)
    expect(slots.find((s) => s.prevId === 'c')!.reason).toBe('date')
  })
})

describe('ロックと同時期', () => {
  it('同時期の相手がロック中なら、単位ごと動かせない', async () => {
    const { placementsForDrop } = await import('./reorder')
    const a = mem('a', { start: { p: 'month', y: 2024, m: 4 } })
    const b = mem('b', { start: { p: 'month', y: 2024, m: 4 } })
    b.placement.locked = true
    const c = mem('c', day(2024, 4, 28))
    const ms = [a, b, c]
    const relations = [{ id: 's', aId: 'a', bId: 'b', type: 'same' as const, createdAt: '2026-03-01T00:00:00.000Z' }]
    const layout = computeLayout(ms, relations)
    expect(layout.items.get('a')!.unitLocked).toBe(true)
    expect(layout.items.get('a')!.locked).toBe(false)
    const rows = buildRows(layout)
    const slot = computeSlots(rows, layout, 'a').find((s) => s.prevId === 'c')!
    const placements = new Map(ms.map((m) => [m.id, m.placement]))
    expect(placementsForDrop(layout, placements, 'a', slot)).toEqual([])
  })
})
