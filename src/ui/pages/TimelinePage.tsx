/** メイン画面：縦型タイムライン */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { formatFuzzyDate } from '../../domain/fuzzyDate'
import { type Slot, placementsForDrop, slotItemIndex } from '../../domain/reorder'
import { yearIndex } from '../../domain/timelineRows'
import type { Id } from '../../domain/types'
import { useFeedback } from '../components/Feedback'
import { Icon } from '../components/Icon'
import { Sheet } from '../components/Sheet'
import { Notices } from '../layout/Notices'
import { memoryIdOf } from '../layout/panes'
import { useListParams, useShowList, useSplitView } from '../layout/splitView'
import { useArchive } from '../state/archive'
import { useSettings } from '../state/settings'
import f from '../styles/forms.module.css'
import { describeSlot, isLargeMove, usePlacementChange } from '../timeline/placement'
import { PositionPanel } from '../timeline/PositionPanel'
import { TimelineView } from '../timeline/TimelineView'
import s from './TimelinePage.module.css'

export function TimelinePage() {
  const archive = useArchive()
  const settings = useSettings()
  // PC の画面で右側に詳細を開いているときは、詳細を開いたまま年表の表示（強調表示など）だけを変える
  const showList = useShowList()
  const [params, setParams] = useListParams()
  const { confirm } = useFeedback()
  const change = usePlacementChange()
  const [reorder, setReorder] = useState(false)
  const [jumpOpen, setJumpOpen] = useState(false)
  const [positionId, setPositionId] = useState<Id | null>(null)
  const [undoStack, setUndoStack] = useState<{ label: string; before: { id: Id; placement: import('../../domain/types').Placement }[] }[]>([])
  const groupId = params.get('group')
  const focusId = params.get('focus')
  const jump = params.get('jump')
  const group = groupId ? archive?.groupById.get(groupId) : null
  // PC の画面で、右側に開いている思い出
  const view = useSplitView()
  const selectedId = view.wide ? memoryIdOf(view.detailPath) : null

  // 指定された記録へスクロール（グループ表示・「タイムラインで見る」から）。
  // PC の画面では年表が開いたままになるため、同じ指定では一度だけ動かす
  const focusedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!focusId || !archive || focusedFor.current === focusId) return
    const el = document.querySelector(`[data-memory-id="${CSS.escape(focusId)}"]`)
    if (!el) return
    el.scrollIntoView({ block: 'center' })
    focusedFor.current = focusId
  }, [focusId, archive])

  // PC の画面の「年へ移動」（ほかの一覧から来たとき）。移動したら指定を消す
  useEffect(() => {
    if (!jump || !archive) return
    const frame = requestAnimationFrame(() => {
      if (/^(year|band)-\d+$/.test(jump)) document.getElementById(jump)?.scrollIntoView({ block: 'start' })
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          next.delete('jump')
          return next
        },
        { replace: true },
      )
    })
    return () => cancelAnimationFrame(frame)
  }, [jump, archive, setParams])

  // PC の画面で、右側に開いた思い出が年表の見えない位置にあれば、見える位置まで動かす。
  // 開いた思い出が変わったときだけ動かす（編集で年表が変わるたびには動かさない）
  const shownFor = useRef<string | null>(null)
  useEffect(() => {
    if (!selectedId || !archive || shownFor.current === selectedId) return
    const el = document.querySelector(`[data-memory-id="${CSS.escape(selectedId)}"]`)
    if (!el) return
    shownFor.current = selectedId
    // 少しでも見えていれば動かさない（年表でカードを押して開いたときに画面が跳ねないように）
    const rect = el.getBoundingClientRect()
    if (rect.bottom < 60 || rect.top > window.innerHeight) el.scrollIntoView({ block: 'center' })
  }, [selectedId, archive])

  const members = useMemo(() => {
    if (!archive || !groupId) return []
    const set = new Set((archive.membersByGroup.get(groupId) ?? []).map((l) => l.memoryId))
    return archive.layout.order.filter((id) => set.has(id))
  }, [archive, groupId])

  const onDrop = useCallback(
    async (id: Id, slot: Slot) => {
      if (!archive || !settings) return
      const memory = archive.memoryById.get(id)!
      const placements = new Map(archive.snapshot.memories.map((m) => [m.id, m.placement]))
      const updates = placementsForDrop(archive.layout, placements, id, slot)
      if (!updates.length) return
      const exclude = new Set(archive.layout.items.get(id)?.unitMembers ?? [id])
      const large = isLargeMove(archive, id, slot.key!, slotItemIndex(archive.rows, slot, exclude))
      if (settings.moveConfirm === 'always' || large) {
        const ok = await confirm({
          title: `「${memory.title}」を移動しますか？`,
          message: (
            <>
              <p>移動先：{describeSlot(archive, slot)}</p>
              <p>日付（{formatFuzzyDate(memory.date)}）は変わりません。表示位置だけが変わります。</p>
            </>
          ),
          confirmLabel: '移動する',
        })
        if (!ok) return
      }
      const before = await change(archive, updates, `「${memory.title}」を移動しました`)
      if (before) setUndoStack((st) => [...st.slice(-19), { label: memory.title, before }])
    },
    [archive, settings, confirm, change],
  )

  const undoLast = async () => {
    const last = undoStack[undoStack.length - 1]
    if (!last || !archive) return
    setUndoStack((st) => st.slice(0, -1))
    await change(archive, last.before, `「${last.label}」の移動を元に戻しました`)
  }

  if (!archive || !settings) return <p className={s.loading}>読み込んでいます…</p>

  const empty = archive.snapshot.memories.length === 0
  const years = yearIndex(archive.rows)

  const jumpTo = (kind: 'year' | 'band', year: number) => {
    setJumpOpen(false)
    requestAnimationFrame(() => document.getElementById(`${kind}-${year}`)?.scrollIntoView({ block: 'start' }))
  }

  const scrollToMember = (dir: 1 | -1) => {
    if (!members.length) return
    const mid = window.innerHeight / 2
    const positions = members.map((id) => {
      const el = document.querySelector(`[data-memory-id="${CSS.escape(id)}"]`)
      return { id, y: el ? el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2 : 0 }
    })
    const target = dir > 0 ? positions.find((p) => p.y > mid + 10) : [...positions].reverse().find((p) => p.y < mid - 10)
    const el = target && document.querySelector(`[data-memory-id="${CSS.escape(target.id)}"]`)
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  return (
    <div className={s.page}>
      <div className={s.toolbar} data-reorder={reorder || undefined}>
        {reorder ? (
          <>
            <span className={s.modeText}>
              並び替え中
              <span className={s.modeHint}>右端の ≡ をドラッグ／カードをタップで詳細な調整</span>
            </span>
            <button type="button" className={`${f.ghost} ${f.small}`} disabled={!undoStack.length} onClick={undoLast}>
              元に戻す
            </button>
            <button type="button" className={`${f.primary} ${f.small}`} onClick={() => setReorder(false)}>
              完了
            </button>
          </>
        ) : (
          <>
            <button type="button" className={`${f.button} ${f.small}`} onClick={() => setJumpOpen(true)} disabled={empty}>
              年へ移動
            </button>
            <span className={s.count}>{archive.snapshot.memories.length}件の記録</span>
            <button type="button" className={`${f.button} ${f.small}`} onClick={() => setReorder(true)} disabled={empty}>
              並び替え
            </button>
          </>
        )}
      </div>

      {group && (
        <div className={s.groupBar}>
          <span className={s.groupName}>
            {group.name}
            <span className={s.groupCount}>{members.length}件を強調表示</span>
          </span>
          <button type="button" className={`${f.ghost} ${f.small}`} onClick={() => scrollToMember(-1)} aria-label="前のメンバーへ">
            <Icon name="up" size={16} />
          </button>
          <button type="button" className={`${f.ghost} ${f.small}`} onClick={() => scrollToMember(1)} aria-label="次のメンバーへ">
            <Icon name="down" size={16} />
          </button>
          <button
            type="button"
            className={`${f.ghost} ${f.small}`}
            onClick={() =>
              setParams(
                (prev) => {
                  prev.delete('group')
                  return prev
                },
                { replace: true },
              )
            }
            aria-label="強調表示をやめる"
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      )}

      {!reorder && <Notices />}

      {empty ? (
        <div className={s.empty}>
          <p className={s.emptyTitle}>最初の思い出を記録しましょう</p>
          <p className={s.emptyText}>
            あの頃よく聴いていた曲と、その時期の出来事を残しておけます。日付ははっきりしなくても大丈夫です（「2019年の春頃」なども記録できます）。
          </p>
          <div className={s.emptyActions}>
            <Link to="/memory/new" className={f.primary}>
              思い出を記録する
            </Link>
            <Link to="/songs" className={f.button}>
              曲から記録する
            </Link>
          </div>
        </div>
      ) : (
        <TimelineView
          archive={archive}
          reorder={reorder}
          highlightGroupId={groupId}
          focusId={focusId}
          selectedId={selectedId}
          onReorderTap={(id) => setPositionId(id)}
          onDrop={onDrop}
        />
      )}

      <Sheet open={jumpOpen} onClose={() => setJumpOpen(false)} title="年・期間へ移動">
        <ul className={s.jumpList}>
          {years.map((y) => (
            <li key={`${y.kind}-${y.year}`}>
              <button type="button" onClick={() => jumpTo(y.kind, y.year)}>
                <span className={y.kind === 'year' ? s.jumpYear : s.jumpBand}>{y.label}</span>
                <span className={s.jumpCount}>{y.count}件</span>
              </button>
            </li>
          ))}
        </ul>
        {archive.snapshot.groups.length > 0 && (
          <>
            <h3 className={s.jumpHeading}>期間グループ</h3>
            <ul className={s.jumpList}>
              {archive.snapshot.groups.map((g) => (
                <li key={g.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setJumpOpen(false)
                      const first = archive.layout.order.find((id) =>
                        (archive.membersByGroup.get(g.id) ?? []).some((l) => l.memoryId === id),
                      )
                      showList(`/?group=${g.id}${first ? `&focus=${first}` : ''}`)
                    }}
                  >
                    <span>{g.name}</span>
                    <span className={s.jumpCount}>{archive.membersByGroup.get(g.id)?.length ?? 0}件</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </Sheet>

      <Sheet
        open={positionId !== null}
        onClose={() => setPositionId(null)}
        title={positionId ? (archive.memoryById.get(positionId)?.title ?? '位置の調整') : '位置の調整'}
      >
        {positionId && archive.memoryById.get(positionId) && <PositionPanel archive={archive} memoryId={positionId} />}
      </Sheet>
    </div>
  )
}
