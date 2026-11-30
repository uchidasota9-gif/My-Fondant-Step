/**
 * タイムライン上の位置の調整（ドラッグ以外の操作）。
 * - 期間内の位置：初め／中頃／終わり／自動
 * - 1つ上へ／1つ下へ
 * - ロック
 * - 前後関係・同時期の指定
 */
import { useState } from 'react'
import { db } from '../../db/db'
import { addRelation, removeRelation, setLocked } from '../../db/repo'
import { formatFuzzyDate, formatKey, isSingleWinter } from '../../domain/fuzzyDate'
import { checkNewRelation } from '../../domain/layout'
import {
  computeSlots,
  currentSlotIndex,
  type PlacementUpdate,
  placementsForDrop,
  positionRatio,
  type PositionPreset,
  presetKey,
} from '../../domain/reorder'
import type { Id, OrderRelation, Placement, RelationType } from '../../domain/types'
import { useFeedback } from '../components/Feedback'
import { Icon } from '../components/Icon'
import { MemoryPicker } from '../components/Pickers'
import f from '../styles/forms.module.css'
import type { Archive } from '../state/archive'
import { describeSlot, usePlacementChange } from './placement'
import s from './PositionPanel.module.css'

function placementsOf(archive: Archive): Map<Id, Placement> {
  return new Map(archive.snapshot.memories.map((m) => [m.id, m.placement]))
}

export function PositionPanel({ archive, memoryId }: { archive: Archive; memoryId: Id }) {
  const change = usePlacementChange()
  const { toast } = useFeedback()
  const item = archive.layout.items.get(memoryId)
  const memory = archive.memoryById.get(memoryId)
  if (!item || !memory) return null
  // 同時期の相手がロック中でも、この記録の位置は変えられない
  const locked = item.unitLocked
  const members = item.unitMembers
  const isDayish = item.interval[1] - item.interval[0] <= 1

  const setKey = (key: number | null, message: string) => {
    const updates: PlacementUpdate[] = members.map((id) => ({
      id,
      placement: { ...archive.memoryById.get(id)!.placement, posKey: key },
    }))
    change(archive, updates.filter((u) => u.placement.posKey !== archive.memoryById.get(u.id)!.placement.posKey), message)
  }

  const preset = (p: PositionPreset) => {
    const key = presetKey(archive.layout, memoryId, p)
    if (key === null) return
    setKey(key, `「${memory.title}」を期間の${p === 'start' ? '初め' : p === 'middle' ? '中頃' : '終わり'}に置きました`)
  }

  const nudge = (dir: -1 | 1) => {
    const slots = computeSlots(archive.rows, archive.layout, memoryId)
    const cur = currentSlotIndex(slots, archive.rows, archive.layout, memoryId)
    if (cur < 0) return
    const candidates = dir < 0 ? slots.slice(0, cur).reverse() : slots.slice(cur + 1)
    const target = candidates.find((x) => x.enabled)
    if (!target) {
      toast({ message: dir < 0 ? '日付の範囲内では、これ以上前に動かせません' : '日付の範囲内では、これ以上後ろに動かせません' })
      return
    }
    change(
      archive,
      placementsForDrop(archive.layout, placementsOf(archive), memoryId, target),
      `移動しました：${describeSlot(archive, target)}`,
    )
  }

  const ratio = positionRatio(item)
  const status = item.isAuto
    ? isSingleWinter(memory.date)
      ? '自動（冬の帯）'
      : '自動（期間の中央）'
    : isDayish
      ? '手動（同じ日の記録の中での順番を調整済み）'
      : `手動（期間の${ratio < 0.34 ? '初め' : ratio > 0.66 ? '終わり' : '中頃'}あたり）`

  return (
    <div className={s.panel}>
      <dl className={s.facts}>
        <div>
          <dt>日付</dt>
          <dd>{formatFuzzyDate(memory.date)}</dd>
        </div>
        <div>
          <dt>表示位置</dt>
          <dd>
            {status}
            <span className={s.sub}>{formatKey(item.key)}ごろ</span>
          </dd>
        </div>
      </dl>

      {!isDayish && (
        <div className={s.bar} aria-hidden="true">
          <span className={s.marker} style={{ left: `${ratio * 100}%` }} />
        </div>
      )}

      {locked && (
        <p className={s.lockedNote}>
          {item.locked ? 'ロック中のため、位置は変更できません。' : '同時期に指定した記録がロック中のため、位置は変更できません。'}
        </p>
      )}

      {!isDayish && (
        <div className={s.presets} role="group" aria-label="期間内の位置">
          <button type="button" className={`${f.button} ${f.small}`} disabled={locked} onClick={() => preset('start')}>
            初め
          </button>
          <button type="button" className={`${f.button} ${f.small}`} disabled={locked} onClick={() => preset('middle')}>
            中頃
          </button>
          <button type="button" className={`${f.button} ${f.small}`} disabled={locked} onClick={() => preset('end')}>
            終わり
          </button>
          <button
            type="button"
            className={`${f.button} ${f.small}`}
            disabled={locked || item.isAuto}
            onClick={() => setKey(null, `「${memory.title}」を自動の位置に戻しました`)}
          >
            自動に戻す
          </button>
        </div>
      )}

      <div className={s.presets}>
        <button type="button" className={`${f.button} ${f.small}`} disabled={locked} onClick={() => nudge(-1)}>
          <Icon name="up" size={16} />
          1つ上へ
        </button>
        <button type="button" className={`${f.button} ${f.small}`} disabled={locked} onClick={() => nudge(1)}>
          <Icon name="down" size={16} />
          1つ下へ
        </button>
        <button
          type="button"
          className={`${f.button} ${f.small}`}
          aria-pressed={item.locked}
          onClick={() =>
            setLocked(db, memoryId, !item.locked, item.key).then(() =>
              toast({ message: item.locked ? 'ロックを解除しました' : 'ロックしました。並び替えで動かなくなります' }),
            )
          }
        >
          <Icon name={item.locked ? 'unlock' : 'lock'} size={16} />
          {item.locked ? 'ロック解除' : 'ロック'}
        </button>
      </div>

      <RelationEditor archive={archive} memoryId={memoryId} />
    </div>
  )
}

function relationText(archive: Archive, r: OrderRelation, selfId: Id): string {
  const otherId = r.aId === selfId ? r.bId : r.aId
  const other = archive.memoryById.get(otherId)
  const name = other ? `「${other.title}」` : '（削除された記録）'
  if (r.type === 'same') return `${name}と同時期`
  return r.aId === selfId ? `${name}より前` : `${name}より後`
}

export function RelationEditor({ archive, memoryId }: { archive: Archive; memoryId: Id }) {
  const { toast, confirm } = useFeedback()
  const [type, setType] = useState<'before' | 'after' | 'same'>('before')
  const [picking, setPicking] = useState(false)
  const relations = archive.snapshot.relations.filter((r) => r.aId === memoryId || r.bId === memoryId)
  const related = new Set(relations.flatMap((r) => [r.aId, r.bId]))

  const add = async (otherId: Id) => {
    const candidate: { aId: Id; bId: Id; type: RelationType } =
      type === 'after' ? { aId: otherId, bId: memoryId, type: 'before' } : { aId: memoryId, bId: otherId, type: type === 'same' ? 'same' : 'before' }
    const check = checkNewRelation(archive.snapshot.memories, archive.snapshot.relations, candidate)
    if (!check.ok) {
      await confirm({ title: '指定できません', message: check.reason, confirmLabel: 'OK', cancelLabel: '閉じる' })
      return
    }
    await addRelation(db, candidate.aId, candidate.bId, candidate.type)
    toast({ message: '前後関係を指定しました。日付は変わりません' })
  }

  return (
    <div className={s.relations}>
      <h3 className={s.relTitle}>前後関係・同時期</h3>
      <p className={f.hint}>日付が曖昧な記録どうしでも、順番を決めておけます。相手の記録が動いても、この関係は守られます。</p>
      {relations.length > 0 && (
        <ul className={s.relList}>
          {relations.map((r) => (
            <li key={r.id}>
              <span>
                この記録は{relationText(archive, r, memoryId)}
                {archive.layout.invalidRelationIds.has(r.id) && <span className={s.invalid}>日付と矛盾するため無効</span>}
              </span>
              <button
                type="button"
                className={`${f.ghost} ${f.small}`}
                onClick={() => removeRelation(db, r.id).then(() => toast({ message: '関係を解除しました' }))}
              >
                解除
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className={s.relAdd}>
        <span className={s.relLead}>この記録を、選んだ記録より</span>
        <div className={f.segmented} role="group" aria-label="関係の種類">
          {(
            [
              ['before', '前'],
              ['after', '後'],
              ['same', '同時期'],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" aria-pressed={type === id} onClick={() => setType(id)}>
              {label}
            </button>
          ))}
        </div>
        <button type="button" className={`${f.button} ${f.small}`} onClick={() => setPicking(true)}>
          記録を選んで指定
        </button>
      </div>
      <MemoryPicker
        open={picking}
        onClose={() => setPicking(false)}
        title={type === 'same' ? '同時期の記録を選ぶ' : type === 'before' ? 'この記録より後に来る記録を選ぶ' : 'この記録より前に来る記録を選ぶ'}
        excludeIds={[memoryId, ...related]}
        onPick={([id]) => id && add(id)}
      />
    </div>
  )
}
