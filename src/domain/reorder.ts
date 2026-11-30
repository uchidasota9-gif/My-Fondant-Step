/**
 * 並び替え（ドラッグ・1つ上へ／下へ）の挿入位置の計算。
 *
 * - 動かすのは表示位置（posKey / tieOrder）だけで、日付は変更しない。
 * - 各挿入位置（スロット）に入れられる位置の範囲を求め、動かす記録の範囲と重ならなければ無効にする。
 * - 年の見出し・冬の帯・記録のない年も、位置の境界として扱う。
 */
import { bandKey, clamp, type Interval, yearStartKey } from './fuzzyDate'
import { KEY_MARGIN, keyRange, type LayoutResult } from './layout'
import type { Row } from './timelineRows'
import type { Id, Placement } from './types'

export interface Slot {
  /** スロットの直前にある行（行配列のインデックス。-1 は先頭） */
  afterRow: number
  /** このスロットに入れたときの位置 */
  key: number | null
  enabled: boolean
  /** 前後の記録（説明表示用） */
  prevId: Id | null
  nextId: Id | null
  /** 年の見出し・冬の帯・空白年など、前後の見出し（説明表示用） */
  prevHeader: Extract<Row, { kind: 'year' | 'band' | 'gap' }> | null
  nextHeader: Extract<Row, { kind: 'year' | 'band' | 'gap' }> | null
  /** 空白年の行そのものに入れるスロット */
  intoGap: boolean
  /** スロット自体に入れられる位置の範囲（見出し・前後の記録から決まる） */
  bounds: Interval | null
  /** 無効な理由：日付の範囲外 / 前後関係による制約 */
  reason: 'date' | 'relation' | null
}

export interface PlacementUpdate {
  id: Id
  placement: Placement
}

/**
 * 動かす記録（とその「同時期」の仲間）を除いた行の並びで、全スロットを求める。
 */
export function computeSlots(rows: Row[], layout: LayoutResult, movingId: Id): Slot[] {
  const moving = layout.items.get(movingId)
  if (!moving) return []
  const exclude = new Set(moving.unitMembers)
  const visible = rows
    .map((row, i) => ({ row, i }))
    .filter(({ row }) => !(row.kind === 'item' && exclude.has(row.id)))
  // 見出しの直後に記録が残らない場合（動かす記録だけの年）も見出しは残す
  const target = moving.feasible
  const allowed = moving.allowed
  const slots: Slot[] = []

  for (let v = -1; v < visible.length; v++) {
    const prev = v >= 0 ? visible[v].row : null
    const next = v + 1 < visible.length ? visible[v + 1].row : null
    // 空白年の行は、その行自体を挿入先として扱う
    if (next && next.kind === 'gap') {
      slots.push(makeSlot(prev, next, v >= 0 ? visible[v].i : -1, boundsBetween(prev, next), target, allowed, false))
      const gapBounds: Interval = [next.lo, next.hi - KEY_MARGIN]
      slots.push(makeSlot(next, visible[v + 2]?.row ?? null, visible[v + 1].i, gapBounds, target, allowed, true))
      v++ // 空白年の直後（次の見出しの直前）には挿入しない
      continue
    }
    slots.push(makeSlot(prev, next, v >= 0 ? visible[v].i : -1, boundsBetween(prev, next), target, allowed, false))
  }
  return slots
}

/** 前後の行から、このスロットに入れられる位置の範囲を求める */
function boundsBetween(prev: Row | null, next: Row | null): Interval | null {
  // 冬の帯の中（帯の見出しの直後、または帯の記録の直後）は帯の位置に固定
  if (prev && (prev.kind === 'band' || (prev.kind === 'item' && prev.zone.type === 'band'))) {
    const k = prev.kind === 'band' ? prev.key : bandKey(prev.zone.year)
    return [k, k]
  }
  let lo = -Infinity
  if (prev) {
    if (prev.kind === 'item') lo = prev.key
    else if (prev.kind === 'year') lo = prev.key
    else if (prev.kind === 'gap') lo = prev.hi
  }
  let hi = Infinity
  if (next) {
    if (next.kind === 'item') {
      hi = next.zone.type === 'band' ? bandKey(next.zone.year) : next.key
    } else if (next.kind === 'year') hi = next.key - KEY_MARGIN
    else if (next.kind === 'band') hi = yearStartKey(next.year + 1) - KEY_MARGIN
    else if (next.kind === 'gap') hi = next.lo - KEY_MARGIN
  }
  // 年の見出しの直後で、次が冬の帯の記録なら（年に記録がない）、年の終わりまで
  return lo <= hi ? [lo, hi] : null
}

function makeSlot(
  prev: Row | null,
  next: Row | null,
  afterRow: number,
  bounds: Interval | null,
  target: Interval,
  allowed: Interval,
  intoGap: boolean,
): Slot {
  const header = (r: Row | null) => (r && r.kind !== 'item' ? r : null)
  const base = {
    afterRow,
    prevId: prev && prev.kind === 'item' ? prev.id : null,
    nextId: next && next.kind === 'item' ? next.id : null,
    prevHeader: header(prev),
    nextHeader: header(next),
    intoGap,
    bounds,
  }
  if (!bounds) return { ...base, key: null, enabled: false, reason: 'date' }
  const lo = Math.max(bounds[0], target[0])
  const hi = Math.min(bounds[1], target[1])
  if (lo > hi) {
    const withinDate = Math.max(bounds[0], allowed[0]) <= Math.min(bounds[1], allowed[1])
    return { ...base, key: null, enabled: false, reason: withinDate ? 'relation' : 'date' }
  }
  const key = Number.isFinite(lo) && Number.isFinite(hi) ? (lo + hi) / 2 : Number.isFinite(lo) ? lo : hi
  return { ...base, key, enabled: true, reason: null }
}

/** スロットに入れたとき、表示順で何番目になるか（動かす記録を除いて数える） */
export function slotItemIndex(rows: Row[], slot: Slot, excludeIds: Set<Id>): number {
  let count = 0
  for (let i = 0; i <= slot.afterRow && i < rows.length; i++) {
    const r = rows[i]
    if (r.kind === 'item' && !excludeIds.has(r.id)) count++
  }
  return count
}

/** いまの位置に相当するスロット（1つ上へ・下へ の基準） */
export function currentSlotIndex(slots: Slot[], rows: Row[], layout: LayoutResult, movingId: Id): number {
  const moving = layout.items.get(movingId)
  if (!moving) return -1
  const exclude = new Set(moving.unitMembers)
  const isMoving = (r: Row) => r.kind === 'item' && exclude.has(r.id)
  const own = rows.findIndex(isMoving)
  let prevRow = -1
  for (let i = own - 1; i >= 0; i--) {
    if (!isMoving(rows[i])) {
      prevRow = i
      break
    }
  }
  return slots.findIndex((s) => s.afterRow === prevRow && !s.intoGap)
}

/**
 * スロットに落としたときの表示位置の更新内容を求める。
 * 同じ位置に並ぶ記録がある場合は tieOrder で順番を決める（必要なら並び順を振り直す）。
 */
export function placementsForDrop(
  layout: LayoutResult,
  placements: Map<Id, Placement>,
  movingId: Id,
  slot: Slot,
): PlacementUpdate[] {
  const moving = layout.items.get(movingId)
  // ロック中の記録（同時期の相手を含む）は動かさない
  if (!moving || moving.unitLocked || !slot.enabled || slot.key === null) return []
  const key = slot.key
  const members = moving.unitMembers
  const memberSet = new Set(members)

  // 同じ位置に並ぶ記録（動かす記録を除く）を表示順で
  const tied = layout.order.filter((id) => !memberSet.has(id) && layout.items.get(id)!.key === key)
  const updates = new Map<Id, Placement>()
  const set = (id: Id, patch: Partial<Placement>) => {
    const current = updates.get(id) ?? placements.get(id)!
    updates.set(id, { ...current, ...patch })
  }
  for (const id of members) set(id, { posKey: key })

  if (tied.length) {
    // 挿入位置：直前の記録の後ろ（直前が同じ位置でなければ先頭）
    const insertAt = slot.prevId && tied.includes(slot.prevId) ? tied.indexOf(slot.prevId) + 1 : 0
    const sequence = [...tied.slice(0, insertAt), ...members, ...tied.slice(insertAt)]
    const tieOf = (id: Id) => placements.get(id)!.tieOrder
    const prevTie = insertAt > 0 ? tieOf(tied[insertAt - 1]) : -Infinity
    const nextTie = insertAt < tied.length ? tieOf(tied[insertAt]) : Infinity
    if (prevTie < nextTie) {
      const lo = Number.isFinite(prevTie) ? prevTie : (Number.isFinite(nextTie) ? nextTie : 0) - 1
      const hi = Number.isFinite(nextTie) ? nextTie : lo + 2
      members.forEach((id, i) => set(id, { tieOrder: lo + ((hi - lo) * (i + 1)) / (members.length + 1) }))
    } else {
      // 間に入れる余地がないので、同じ位置の記録の順番を表示順のまま振り直す
      sequence.forEach((id, i) => set(id, { tieOrder: i }))
    }
  }

  return [...updates.entries()]
    .filter(([id, p]) => {
      const before = placements.get(id)!
      return before.posKey !== p.posKey || before.tieOrder !== p.tieOrder
    })
    .map(([id, placement]) => ({ id, placement }))
}

/** 期間内の位置のプリセット（初め・中頃・終わり） */
export type PositionPreset = 'start' | 'middle' | 'end'

export function presetKey(layout: LayoutResult, id: Id, preset: PositionPreset): number | null {
  const item = layout.items.get(id)
  if (!item) return null
  const [lo, hi] = keyRange(item.interval)
  const ratio = preset === 'start' ? 1 / 6 : preset === 'middle' ? 1 / 2 : 5 / 6
  return clamp(lo + (hi - lo) * ratio, item.feasible[0], item.feasible[1])
}

/** 位置が期間のどのあたりか（0〜1。説明表示用） */
export function positionRatio(item: { key: number; interval: Interval }): number {
  const [lo, hi] = keyRange(item.interval)
  if (hi <= lo) return 0.5
  return clamp((item.key - lo) / (hi - lo), 0, 1)
}
