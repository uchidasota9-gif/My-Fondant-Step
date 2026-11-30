/**
 * タイムラインの配置計算。
 *
 * 入力：各思い出の「日付」と「表示位置（posKey / tieOrder）」と「前後関係」。
 * 出力：表示順と、各思い出の実際の位置（key）。
 *
 * 日付は一切変更しない。日付から求めた範囲の中で位置を決める。
 */
import {
  allowedInterval,
  autoKey,
  clamp,
  dateInterval,
  type FuzzyDate,
  type Interval,
} from './fuzzyDate'
import type { Id, OrderRelation, Placement } from './types'

/** 区間の終端は含まないので、位置として使える最大値は終端より少し前にする。 */
export const KEY_MARGIN = 1 / 512

export function keyRange([lo, hi]: Interval): Interval {
  return [lo, Math.max(lo, hi - KEY_MARGIN)]
}

export interface LayoutMemory {
  id: Id
  date: FuzzyDate
  placement: Placement
  createdAt: string
}

export interface LayoutItem {
  id: Id
  /** 実際の表示位置（日数） */
  key: number
  /** 日付が示す区間 */
  interval: Interval
  /** 位置として取りうる範囲（「頃」で広がる） */
  allowed: Interval
  /** 前後関係・同時期を考慮したうえで動かせる範囲 */
  feasible: Interval
  /** 「同時期」でまとめられた単位の代表ID（単独なら自分） */
  unitId: Id
  /** 同じ単位のメンバー（自分を含む） */
  unitMembers: Id[]
  isAuto: boolean
  locked: boolean
  /** 同時期の単位の中にロック中の記録がある（単位ごと動かせない） */
  unitLocked: boolean
  tieOrder: number
}

export interface LayoutResult {
  order: Id[]
  items: Map<Id, LayoutItem>
  /** 適用できなかった（矛盾・循環・相手が存在しない）関係 */
  invalidRelationIds: Set<Id>
}

interface Unit {
  id: Id
  members: LayoutMemory[]
  range: Interval
  base: number
  weight: number
  tieOrder: number
  createdAt: string
}

class UnionFind {
  private parent = new Map<Id, Id>()
  find(x: Id): Id {
    let p = this.parent.get(x) ?? x
    if (p === x) return x
    p = this.find(p)
    this.parent.set(x, p)
    return p
  }
  union(a: Id, b: Id): void {
    const ra = this.find(a)
    const rb = this.find(b)
    if (ra !== rb) this.parent.set(rb, ra)
  }
  clone(): UnionFind {
    const u = new UnionFind()
    u.parent = new Map(this.parent)
    return u
  }
}

function intersect(a: Interval, b: Interval): Interval | null {
  const lo = Math.max(a[0], b[0])
  const hi = Math.min(a[1], b[1])
  return lo <= hi ? [lo, hi] : null
}

function byCreated<T extends { createdAt: string; id: string }>(a: T, b: T): number {
  return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

interface Bounds {
  E: Map<Id, number>
  L: Map<Id, number>
  topo: Id[]
}

/**
 * 「前」の関係（単位間の有向辺）から、各単位の最早位置 E と最遅位置 L を求める。
 * 循環していれば null。
 */
function computeBounds(units: Map<Id, Unit>, edges: Map<Id, Set<Id>>): Bounds | null {
  const indeg = new Map<Id, number>()
  const involved = new Set<Id>()
  for (const [a, succ] of edges) {
    involved.add(a)
    for (const b of succ) {
      involved.add(b)
      indeg.set(b, (indeg.get(b) ?? 0) + 1)
    }
  }
  const queue = [...involved].filter((u) => !indeg.get(u)).sort()
  const topo: Id[] = []
  while (queue.length) {
    const u = queue.shift() as Id
    topo.push(u)
    for (const v of edges.get(u) ?? []) {
      const d = (indeg.get(v) ?? 0) - 1
      indeg.set(v, d)
      if (d === 0) queue.push(v)
    }
  }
  if (topo.length !== involved.size) return null
  const E = new Map<Id, number>()
  const L = new Map<Id, number>()
  for (const u of topo) {
    E.set(u, Math.max(E.get(u) ?? -Infinity, units.get(u)!.range[0]))
    for (const v of edges.get(u) ?? []) {
      E.set(v, Math.max(E.get(v) ?? -Infinity, E.get(u)!))
    }
  }
  const preds = new Map<Id, Id[]>()
  for (const [a, succ] of edges) for (const b of succ) preds.set(b, [...(preds.get(b) ?? []), a])
  for (let i = topo.length - 1; i >= 0; i--) {
    const u = topo[i]
    L.set(u, Math.min(L.get(u) ?? Infinity, units.get(u)!.range[1]))
    for (const p of preds.get(u) ?? []) {
      L.set(p, Math.min(L.get(p) ?? Infinity, L.get(u)!))
    }
  }
  return { E, L, topo }
}

function boundsFeasible(b: Bounds): boolean {
  for (const u of b.topo) if (b.E.get(u)! > b.L.get(u)!) return false
  return true
}

export function computeLayout(memories: LayoutMemory[], relations: OrderRelation[]): LayoutResult {
  const byId = new Map(memories.map((m) => [m.id, m]))
  const invalid = new Set<Id>()
  const ranges = new Map<Id, Interval>()
  const bases = new Map<Id, number>()
  for (const m of memories) {
    const range = keyRange(allowedInterval(m.date))
    ranges.set(m.id, range)
    const raw = m.placement.posKey ?? autoKey(m.date)
    bases.set(m.id, clamp(raw, range[0], range[1]))
  }

  const sorted = [...relations].sort(byCreated)

  // 1) 同時期：共通の範囲がある場合だけまとめる
  let uf = new UnionFind()
  const setRange = new Map<Id, Interval>()
  const rangeOf = (root: Id): Interval => setRange.get(root) ?? ranges.get(root)!
  for (const r of sorted) {
    if (r.type !== 'same') continue
    if (!byId.has(r.aId) || !byId.has(r.bId) || r.aId === r.bId) {
      invalid.add(r.id)
      continue
    }
    const ra = uf.find(r.aId)
    const rb = uf.find(r.bId)
    if (ra === rb) continue
    const common = intersect(rangeOf(ra), rangeOf(rb))
    if (!common) {
      invalid.add(r.id)
      continue
    }
    uf.union(ra, rb)
    setRange.set(uf.find(ra), common)
  }

  // 2) 単位を作る
  const units = new Map<Id, Unit>()
  const unitOf = new Map<Id, Id>()
  for (const m of memories) {
    const root = uf.find(m.id)
    unitOf.set(m.id, root)
    let unit = units.get(root)
    if (!unit) {
      unit = { id: root, members: [], range: rangeOf(root), base: 0, weight: 0, tieOrder: 0, createdAt: m.createdAt }
      units.set(root, unit)
    }
    unit.members.push(m)
  }
  for (const unit of units.values()) {
    unit.members.sort((a, b) => a.placement.tieOrder - b.placement.tieOrder || byCreated(a, b))
    const manual = unit.members.filter((m) => m.placement.posKey !== null)
    const source = manual.length ? manual : unit.members
    const mean = source.reduce((s, m) => s + bases.get(m.id)!, 0) / source.length
    unit.base = clamp(mean, unit.range[0], unit.range[1])
    const width = Math.max(unit.range[1] - unit.range[0], 1)
    const locked = unit.members.some((m) => m.placement.locked)
    unit.weight = locked ? 1e9 : 1 / width
    unit.tieOrder = Math.min(...unit.members.map((m) => m.placement.tieOrder))
    unit.createdAt = unit.members.reduce((min, m) => (m.createdAt < min ? m.createdAt : min), unit.members[0].createdAt)
  }

  // 3) 「前」の関係：循環や日付上ありえないものは除外
  const edges = new Map<Id, Set<Id>>()
  let bounds: Bounds = { E: new Map(), L: new Map(), topo: [] }
  for (const r of sorted) {
    if (r.type !== 'before') continue
    if (!byId.has(r.aId) || !byId.has(r.bId)) {
      invalid.add(r.id)
      continue
    }
    const ua = unitOf.get(r.aId)!
    const ub = unitOf.get(r.bId)!
    if (ua === ub) {
      invalid.add(r.id)
      continue
    }
    if (edges.get(ua)?.has(ub)) continue
    const trial = new Map([...edges].map(([k, v]) => [k, new Set(v)]))
    if (!trial.has(ua)) trial.set(ua, new Set())
    trial.get(ua)!.add(ub)
    const b = computeBounds(units, trial)
    if (!b || !boundsFeasible(b)) {
      invalid.add(r.id)
      continue
    }
    edges.clear()
    for (const [k, v] of trial) edges.set(k, v)
    bounds = b
  }

  // 4) 位置を決める
  const key = new Map<Id, number>()
  const E = (u: Id) => bounds.E.get(u) ?? units.get(u)!.range[0]
  const L = (u: Id) => bounds.L.get(u) ?? units.get(u)!.range[1]
  for (const unit of units.values()) key.set(unit.id, clamp(unit.base, E(unit.id), L(unit.id)))

  const edgeList: [Id, Id][] = []
  for (const [a, succ] of edges) for (const b of succ) edgeList.push([a, b])
  // 違反している組を、範囲の狭い（日付が正確な）方ほど動かさずに近づける
  for (let iter = 0; iter < 50; iter++) {
    let changed = false
    for (const [a, b] of edgeList) {
      const ka = key.get(a)!
      const kb = key.get(b)!
      if (ka <= kb) continue
      const wa = units.get(a)!.weight
      const wb = units.get(b)!.weight
      const lockedA = units.get(a)!.members.some((x) => x.placement.locked)
      const lockedB = units.get(b)!.members.some((x) => x.placement.locked)
      // ロック中の側は動かさず、相手を合わせる
      const m = lockedA && !lockedB ? ka : lockedB && !lockedA ? kb : (wa * ka + wb * kb) / (wa + wb)
      key.set(a, clamp(m, E(a), L(a)))
      key.set(b, clamp(m, E(b), L(b)))
      changed = true
    }
    if (!changed) break
  }
  // 最後に順方向に1回確認して、違反を残さない
  const preds = new Map<Id, Id[]>()
  for (const [a, b] of edgeList) preds.set(b, [...(preds.get(b) ?? []), a])
  for (const u of bounds.topo) {
    for (const p of preds.get(u) ?? []) {
      if (key.get(p)! > key.get(u)!) key.set(u, key.get(p)!)
    }
  }

  // 5) 並べる
  const unitList = [...units.values()].sort(
    (a, b) => key.get(a.id)! - key.get(b.id)! || a.tieOrder - b.tieOrder || byCreated(a, b),
  )
  const orderedUnits: Unit[] = []
  for (let i = 0; i < unitList.length; ) {
    let j = i + 1
    while (j < unitList.length && key.get(unitList[j].id) === key.get(unitList[i].id)) j++
    const cluster = unitList.slice(i, j)
    orderedUnits.push(...(cluster.length > 1 ? orderCluster(cluster, edges) : cluster))
    i = j
  }

  const items = new Map<Id, LayoutItem>()
  const order: Id[] = []
  for (const unit of orderedUnits) {
    const memberIds = unit.members.map((m) => m.id)
    const unitLocked = unit.members.some((m) => m.placement.locked)
    for (const m of unit.members) {
      order.push(m.id)
      items.set(m.id, {
        id: m.id,
        key: key.get(unit.id)!,
        interval: dateInterval(m.date),
        allowed: ranges.get(m.id)!,
        feasible: [E(unit.id), L(unit.id)],
        unitId: unit.id,
        unitMembers: memberIds,
        isAuto: m.placement.posKey === null,
        locked: m.placement.locked,
        unitLocked,
        tieOrder: m.placement.tieOrder,
      })
    }
  }
  return { order, items, invalidRelationIds: invalid }
}

/** 同じ位置に並ぶ単位を、前後関係を守りつつ元の順序をなるべく保って並べる */
function orderCluster(cluster: Unit[], edges: Map<Id, Set<Id>>): Unit[] {
  const ids = new Set(cluster.map((u) => u.id))
  const indeg = new Map<Id, number>(cluster.map((u) => [u.id, 0]))
  for (const u of cluster) {
    for (const v of edges.get(u.id) ?? []) if (ids.has(v)) indeg.set(v, indeg.get(v)! + 1)
  }
  const result: Unit[] = []
  const remaining = [...cluster]
  while (remaining.length) {
    const idx = remaining.findIndex((u) => indeg.get(u.id) === 0)
    const pick = remaining.splice(idx === -1 ? 0 : idx, 1)[0]
    result.push(pick)
    for (const v of edges.get(pick.id) ?? []) if (ids.has(v)) indeg.set(v, indeg.get(v)! - 1)
  }
  return result
}

// ───────────────────────── 前後関係の検証 ─────────────────────────

export type RelationCheck = { ok: true } | { ok: false; reason: string }

/**
 * 新しい関係を追加できるか検証する（追加前に UI から呼ぶ）。
 * 日付・既存の関係と矛盾する場合は理由を返す。
 */
export function checkNewRelation(
  memories: LayoutMemory[],
  relations: OrderRelation[],
  candidate: Pick<OrderRelation, 'aId' | 'bId' | 'type'>,
): RelationCheck {
  if (candidate.aId === candidate.bId) return { ok: false, reason: '同じ記録どうしには指定できません' }
  const dup = relations.find(
    (r) =>
      r.type === candidate.type &&
      ((r.aId === candidate.aId && r.bId === candidate.bId) ||
        (candidate.type === 'same' && r.aId === candidate.bId && r.bId === candidate.aId)),
  )
  if (dup) return { ok: false, reason: 'すでに同じ関係が指定されています' }
  const opposite = relations.find(
    (r) =>
      (r.type === 'before' && candidate.type === 'before' && r.aId === candidate.bId && r.bId === candidate.aId) ||
      (r.type !== candidate.type &&
        ((r.aId === candidate.aId && r.bId === candidate.bId) || (r.aId === candidate.bId && r.bId === candidate.aId))),
  )
  if (opposite) return { ok: false, reason: 'この2件には別の関係がすでに指定されています。先にそちらを解除してください' }

  const trialRelation: OrderRelation = {
    id: '__candidate__',
    ...candidate,
    createdAt: '9999-12-31T23:59:59.999Z',
  }
  const result = computeLayout(memories, [...relations, trialRelation])
  if (!result.invalidRelationIds.has(trialRelation.id)) return { ok: true }
  if (candidate.type === 'same') {
    return { ok: false, reason: '2件の日付の範囲が重ならないため、同時期にはできません' }
  }
  const a = memories.find((m) => m.id === candidate.aId)
  const b = memories.find((m) => m.id === candidate.bId)
  if (a && b) {
    const ra = keyRange(allowedInterval(a.date))
    const rb = keyRange(allowedInterval(b.date))
    if (ra[0] > rb[1]) return { ok: false, reason: '日付の上では、前にしたい記録の方が必ず後になります' }
  }
  return { ok: false, reason: '既存の前後関係と矛盾します（順番が循環する、または日付の範囲に収まりません）' }
}

/**
 * 日付を変更したときに成り立たなくなる関係を列挙する（保存前の確認用）。
 */
export function relationsBrokenByDateChange(
  memories: LayoutMemory[],
  relations: OrderRelation[],
  memoryId: Id,
  newDate: FuzzyDate,
): OrderRelation[] {
  const before = computeLayout(memories, relations).invalidRelationIds
  const changed = memories.map((m) => (m.id === memoryId ? { ...m, date: newDate } : m))
  const after = computeLayout(changed, relations).invalidRelationIds
  return relations.filter((r) => after.has(r.id) && !before.has(r.id))
}
