/**
 * 表示位置の変更（ドラッグ・1つ上へ／下へ・期間内の位置）を、確認と「元に戻す」付きで適用する。
 * 変更するのは posKey / tieOrder だけで、日付は変更しない。
 */
import { useCallback } from 'react'
import { db } from '../../db/db'
import { setPlacements } from '../../db/repo'
import { formatFuzzyDate } from '../../domain/fuzzyDate'
import type { PlacementUpdate, Slot } from '../../domain/reorder'
import { zoneOfKey } from '../../domain/timelineRows'
import type { Id } from '../../domain/types'
import { useFeedback } from '../components/Feedback'
import type { Archive } from '../state/archive'

function short(archive: Archive, id: Id): string {
  const m = archive.memoryById.get(id)
  if (!m) return ''
  const title = m.title.length > 14 ? `${m.title.slice(0, 13)}…` : m.title
  return `${formatFuzzyDate(m.date)}「${title}」`
}

/** 移動先の説明（指を離す前に表示する） */
export function describeSlot(archive: Archive, slot: Slot): string {
  if (slot.intoGap && slot.prevHeader?.kind === 'gap') {
    const g = slot.prevHeader
    return g.fromYear === g.toYear ? `${g.fromYear}年（記録のない年）` : `${g.fromYear}〜${g.toYear}年（記録のない期間）`
  }
  const prev = slot.prevId ? short(archive, slot.prevId) : null
  const next = slot.nextId ? short(archive, slot.nextId) : null
  const ph = slot.prevHeader
  if (ph?.kind === 'band') {
    const label = `${ph.year}〜${String((ph.year + 1) % 100).padStart(2, '0')}年 冬の帯`
    return next ? `${label}の先頭（${next}の前）` : label
  }
  if (ph?.kind === 'year') return next ? `${ph.year}年の最初（${next}の前）` : `${ph.year}年`
  if (prev && next) return `${prev}と${next}の間`
  if (prev) return `${prev}の後`
  if (next) return `${next}の前`
  return 'ここ'
}

export function slotReason(archive: Archive, id: Id, slot: Slot): string {
  const m = archive.memoryById.get(id)
  if (slot.reason === 'relation') return '前後関係・同時期の指定があるため、ここには置けません'
  return `日付（${m ? formatFuzzyDate(m.date) : ''}）の範囲外のため、ここには置けません`
}

/** 年・冬の帯をまたぐ、または5件以上離れる移動か */
export function isLargeMove(archive: Archive, id: Id, newKey: number, newIndex: number): boolean {
  const item = archive.layout.items.get(id)
  if (!item) return false
  const before = zoneOfKey(item.key)
  const after = zoneOfKey(newKey)
  const exclude = new Set(item.unitMembers)
  const firstIndex = archive.layout.order.findIndex((x) => exclude.has(x))
  const oldIndex = archive.layout.order.slice(0, firstIndex).filter((x) => !exclude.has(x)).length
  return before.type !== after.type || before.year !== after.year || Math.abs(newIndex - oldIndex) >= 5
}

export function usePlacementChange() {
  const { toast } = useFeedback()
  return useCallback(
    async (archive: Archive, updates: PlacementUpdate[], message: string) => {
      if (!updates.length) {
        toast({ message: '位置は変わりません' })
        return false
      }
      const before = updates.map((u) => ({ id: u.id, placement: archive.memoryById.get(u.id)!.placement }))
      try {
        await setPlacements(db, updates)
      } catch (e) {
        toast({ message: `移動できませんでした：${(e as Error).message}`, tone: 'error' })
        return false
      }
      toast({
        message,
        action: {
          label: '元に戻す',
          onClick: () => {
            setPlacements(db, before).then(
              () => toast({ message: '元に戻しました' }),
              (e) => toast({ message: `元に戻せませんでした：${(e as Error).message}`, tone: 'error' }),
            )
          },
        },
      })
      return before
    },
    [toast],
  )
}
