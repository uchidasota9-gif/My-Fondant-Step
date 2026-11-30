/**
 * 期間グループの表示（C方式）。
 * - タイムライン上で連続する2件以上のメンバーを枠で囲む（最大2重、交差する枠は描かない）。
 * - 枠にならない所属は、カードの小さなラベルで示す。
 * - グループごとの表示設定：prefer（枠を優先）/ auto（自動）/ label（ラベルのみ）。
 */
import type { Row } from './timelineRows'
import type { FrameMode, Id } from './types'

export interface FrameGroup {
  id: Id
  frameMode: FrameMode
  createdAt: string
}

export interface Frame {
  key: string
  groupIds: Id[]
  /** 表示順の通し番号（item.index）での範囲。両端を含む */
  start: number
  end: number
  /** 0 = 外側、1 = 内側 */
  depth: number
}

export interface FrameLayout {
  frames: Frame[]
  /** 枠で表されていない所属（カードにラベルで表示） */
  labels: Map<Id, Id[]>
}

export const MAX_FRAME_DEPTH = 2

interface Candidate {
  groupId: Id
  start: number
  end: number
  prefer: boolean
  createdAt: string
}

export function computeFrames(rows: Row[], membership: Map<Id, Id[]>, groups: FrameGroup[]): FrameLayout {
  const groupById = new Map(groups.map((g) => [g.id, g]))
  const items = rows.filter((r): r is Extract<Row, { kind: 'item' }> => r.kind === 'item')

  // 見出しで区切られた区間（枠は見出しをまたがない）
  const segmentOf = new Map<number, number>()
  let segment = -1
  for (const r of rows) {
    if (r.kind !== 'item') segment++
    else segmentOf.set(r.index, segment)
  }

  // 1) 候補：同じ区間で連続する2件以上のメンバー
  const candidates: Candidate[] = []
  for (const g of groups) {
    if (g.frameMode === 'label') continue
    let runStart: number | null = null
    let prev: Extract<Row, { kind: 'item' }> | null = null
    const flush = (end: number) => {
      if (runStart !== null && end - runStart >= 1) {
        candidates.push({ groupId: g.id, start: runStart, end, prefer: g.frameMode === 'prefer', createdAt: g.createdAt })
      }
      runStart = null
    }
    for (const item of items) {
      const isMember = membership.get(item.id)?.includes(g.id) ?? false
      const continues = prev !== null && segmentOf.get(prev.index) === segmentOf.get(item.index)
      if (isMember) {
        if (runStart === null || !continues) {
          if (prev) flush(prev.index)
          runStart = item.index
        }
      } else if (prev) {
        flush(prev.index)
      }
      prev = item
    }
    if (prev) flush(prev.index)
  }

  candidates.sort(
    (a, b) =>
      Number(b.prefer) - Number(a.prefer) ||
      b.end - b.start - (a.end - a.start) ||
      (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0) ||
      a.start - b.start,
  )

  // 2) 交差せず、2重までに収まるものだけ採用する
  const selected: { groupIds: Id[]; start: number; end: number }[] = []
  for (const c of candidates) {
    const same = selected.find((s) => s.start === c.start && s.end === c.end)
    if (same) {
      same.groupIds.push(c.groupId)
      continue
    }
    let ok = true
    for (const s of selected) {
      const overlaps = c.start <= s.end && s.start <= c.end
      const nested = (c.start >= s.start && c.end <= s.end) || (s.start >= c.start && s.end <= c.end)
      if (overlaps && !nested) {
        ok = false
        break
      }
    }
    if (!ok) continue
    let maxCover = 0
    for (let i = c.start; i <= c.end; i++) {
      const cover = selected.filter((s) => s.start <= i && i <= s.end).length
      maxCover = Math.max(maxCover, cover)
    }
    if (maxCover + 1 > MAX_FRAME_DEPTH) continue
    selected.push({ groupIds: [c.groupId], start: c.start, end: c.end })
  }

  const frames: Frame[] = selected
    .map((s) => ({
      key: `${s.start}-${s.end}-${s.groupIds.join('+')}`,
      groupIds: s.groupIds,
      start: s.start,
      end: s.end,
      depth: selected.filter((o) => o !== s && o.start <= s.start && s.end <= o.end && !(o.start === s.start && o.end === s.end)).length,
    }))
    .sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start))

  // 3) 枠で表されない所属はラベルにする
  const labels = new Map<Id, Id[]>()
  for (const item of items) {
    const memberOf = (membership.get(item.id) ?? []).filter((gid) => groupById.has(gid))
    const framed = new Set(
      frames.filter((f) => f.start <= item.index && item.index <= f.end).flatMap((f) => f.groupIds),
    )
    const rest = memberOf.filter((gid) => !framed.has(gid))
    if (rest.length) labels.set(item.id, rest)
  }
  return { frames, labels }
}
