/**
 * 配置結果（順序と位置）を、タイムラインの表示行に変換する。
 * 年の見出し・冬の帯・記録のない年の畳み込み・月の目盛り・時間差に応じた間隔を決める。
 */
import { bandKey, bandYearOfKey, fromDayNumber, intervalLength, yearOfKey, yearStartKey } from './fuzzyDate'
import type { LayoutResult } from './layout'
import type { Id } from './types'

export type Zone = { type: 'year'; year: number } | { type: 'band'; year: number }

export type Row =
  | { kind: 'year'; year: number; key: number; count: number }
  | { kind: 'band'; year: number; key: number; count: number }
  | { kind: 'gap'; fromYear: number; toYear: number; lo: number; hi: number }
  | {
      kind: 'item'
      id: Id
      key: number
      zone: Zone
      /** この記録の位置で月が変わるなら、その月（軸に小さく表示） */
      monthTick: number | null
      /** 直前の記録との時間差に応じた追加の間隔（px） */
      spacing: number
      /** 表示順での通し番号（0始まり） */
      index: number
    }

export function zoneOfKey(key: number): Zone {
  const band = bandYearOfKey(key)
  if (band !== null) return { type: 'band', year: band }
  return { type: 'year', year: yearOfKey(key) }
}

function zoneId(z: Zone): string {
  return `${z.type}:${z.year}`
}

/** その区域が覆う最初と最後の暦年（冬の帯は年をまたぐ） */
function zoneYears(z: Zone): [number, number] {
  return z.type === 'year' ? [z.year, z.year] : [z.year, z.year + 1]
}

export function spacingForGap(days: number): number {
  if (days <= 0) return 0
  return Math.min(28, Math.round(6 * Math.log2(1 + days / 7)))
}

export function buildRows(layout: LayoutResult): Row[] {
  const rows: Row[] = []
  let prevZone: Zone | null = null
  let prevKey: number | null = null
  let lastTick: number | null = null
  let header: Extract<Row, { kind: 'year' | 'band' }> | null = null

  layout.order.forEach((id, index) => {
    const item = layout.items.get(id)!
    const zone = zoneOfKey(item.key)
    if (!prevZone || zoneId(prevZone) !== zoneId(zone)) {
      if (prevZone) {
        const lastCovered = zoneYears(prevZone)[1]
        const firstCovered = zoneYears(zone)[0]
        if (firstCovered - lastCovered > 1) {
          rows.push({
            kind: 'gap',
            fromYear: lastCovered + 1,
            toYear: firstCovered - 1,
            lo: yearStartKey(lastCovered + 1),
            hi: yearStartKey(firstCovered),
          })
        }
      }
      header =
        zone.type === 'year'
          ? { kind: 'year', year: zone.year, key: yearStartKey(zone.year), count: 0 }
          : { kind: 'band', year: zone.year, key: bandKey(zone.year), count: 0 }
      rows.push(header)
      prevKey = null
      lastTick = null
      prevZone = zone
    }
    header!.count++

    let monthTick: number | null = null
    if (zone.type === 'year' && intervalLength(item.interval) <= 45) {
      const m = fromDayNumber(item.key).m
      if (m !== lastTick) {
        monthTick = m
        lastTick = m
      }
    }
    const spacing = prevKey === null ? 0 : spacingForGap(item.key - prevKey)
    prevKey = item.key
    rows.push({ kind: 'item', id, key: item.key, zone, monthTick, spacing, index })
  })
  return rows
}

/** 年ごとの件数（年へ移動するためのメニュー用） */
export function yearIndex(rows: Row[]): { label: string; year: number; kind: 'year' | 'band'; count: number }[] {
  return rows
    .filter((r): r is Extract<Row, { kind: 'year' | 'band' }> => r.kind === 'year' || r.kind === 'band')
    .map((r) => ({
      label: r.kind === 'year' ? `${r.year}` : `${r.year}〜${String((r.year + 1) % 100).padStart(2, '0')} 冬`,
      year: r.year,
      kind: r.kind,
      count: r.count,
    }))
}
