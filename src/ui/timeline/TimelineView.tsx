/**
 * タイムライン本体。表示行（年・冬の帯・空白年・記録）とグループ枠を入れ子の構造にして描く。
 */
import { type CSSProperties, memo, type ReactNode, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router'
import { formatFuzzyDate, isSingleWinter } from '../../domain/fuzzyDate'
import type { Frame } from '../../domain/groupFrames'
import type { Slot } from '../../domain/reorder'
import type { Row } from '../../domain/timelineRows'
import type { Id } from '../../domain/types'
import { Icon } from '../components/Icon'
import { Artwork, PhotoThumb } from '../components/Media'
import { useArtworkColor } from '../hooks/artworkColor'
import { useInView } from '../hooks/media'
import { type Archive, coverPhotoOf } from '../state/archive'
import { useDragView, useReorderDrag } from './drag'
import { describeSlot, slotReason } from './placement'
import s from './Timeline.module.css'

type Node =
  | { kind: 'row'; row: Row; rowIndex: number }
  | { kind: 'band'; row: Extract<Row, { kind: 'band' }>; rowIndex: number; children: Node[] }
  | { kind: 'frame'; frame: Frame; children: Node[] }

/** 行とグループ枠から、描画用の入れ子構造を作る */
export function buildTree(rows: Row[], frames: Frame[]): Node[] {
  const root: Node[] = []
  const stack: { node: Extract<Node, { kind: 'band' | 'frame' }>; end: number }[] = []
  const target = () => (stack.length ? stack[stack.length - 1].node.children : root)
  const closeFrames = (until: (end: number) => boolean) => {
    while (stack.length && stack[stack.length - 1].node.kind === 'frame' && until(stack[stack.length - 1].end)) stack.pop()
  }
  const sortedFrames = [...frames].sort((a, b) => a.start - b.start || a.depth - b.depth)
  rows.forEach((row, rowIndex) => {
    if (row.kind !== 'item') {
      // 見出しで枠と冬の帯を閉じる
      stack.length = 0
      if (row.kind === 'band') {
        const band: Extract<Node, { kind: 'band' }> = { kind: 'band', row, rowIndex, children: [] }
        root.push(band)
        stack.push({ node: band, end: Infinity })
      } else root.push({ kind: 'row', row, rowIndex })
      return
    }
    closeFrames((end) => end < row.index)
    for (const frame of sortedFrames) {
      if (frame.start !== row.index) continue
      const node: Extract<Node, { kind: 'frame' }> = { kind: 'frame', frame, children: [] }
      target().push(node)
      stack.push({ node, end: frame.end })
    }
    target().push({ kind: 'row', row, rowIndex })
    closeFrames((end) => end <= row.index)
  })
  return root
}

export interface TimelineViewProps {
  archive: Archive
  reorder: boolean
  highlightGroupId: Id | null
  focusId: Id | null
  /** PC の画面で、右側に開いている思い出 */
  selectedId?: Id | null
  onReorderTap: (id: Id) => void
  onDrop: (id: Id, slot: Slot) => void
}

export function TimelineView({ archive, reorder, highlightGroupId, focusId, selectedId = null, onReorderTap, onDrop }: TimelineViewProps) {
  const container = useRef<HTMLDivElement>(null)
  const drag = useReorderDrag({ archive, container, enabled: reorder, onDrop })
  const tree = buildTree(archive.rows, archive.frames.frames)
  const highlighted = highlightGroupId
    ? new Set((archive.membersByGroup.get(highlightGroupId) ?? []).map((l) => l.memoryId))
    : null

  const renderNodes = (nodes: Node[]): ReactNode =>
    nodes.map((node) => {
      if (node.kind === 'frame') {
        const names = node.frame.groupIds.map((g) => archive.groupById.get(g)?.name).filter(Boolean)
        return (
          <div key={`f-${node.frame.key}`} className={s.frame} data-depth={node.frame.depth}>
            <span className={s.frameLabel}>{names.join('・')}</span>
            {renderNodes(node.children)}
          </div>
        )
      }
      if (node.kind === 'band') {
        return (
          <section key={`b-${node.row.year}`} className={s.band} id={`band-${node.row.year}`} data-row={node.rowIndex}>
            <h2 className={s.bandLabel}>
              {node.row.year}〜{String((node.row.year + 1) % 100).padStart(2, '0')} 冬
            </h2>
            {renderNodes(node.children)}
          </section>
        )
      }
      const { row, rowIndex } = node
      if (row.kind === 'year') {
        return (
          <h2 key={`y-${row.year}`} className={s.year} id={`year-${row.year}`} data-row={rowIndex}>
            <span className={s.yearNumber}>{row.year}</span>
          </h2>
        )
      }
      if (row.kind === 'gap') {
        return (
          <div key={`g-${row.fromYear}`} className={s.gap} data-row={rowIndex}>
            {row.fromYear === row.toYear ? `${row.fromYear}` : `${row.fromYear} – ${row.toYear}`}
            <span className={s.gapNote}>記録なし</span>
          </div>
        )
      }
      if (row.kind !== 'item') return null
      return (
        <MemoryRow
          key={row.id}
          archive={archive}
          row={row}
          rowIndex={rowIndex}
          reorder={reorder}
          dimmed={highlighted ? !highlighted.has(row.id) : false}
          focused={focusId === row.id}
          selected={selectedId === row.id}
          labels={archive.frames.labels.get(row.id) ?? []}
          onReorderTap={onReorderTap}
          startDrag={drag.start}
        />
      )
    })

  return (
    <div ref={container} className={s.timeline} data-reorder={reorder || undefined}>
      {renderNodes(tree)}
      <DragIndicator archive={archive} />
    </div>
  )
}

/** カードに小さく並べる、2曲目以降のジャケットの数（これを超える分は「+N」） */
const MORE_SONGS = 4

/** 日付の折り返し位置：「〜」と「年」の後でだけ折り返す（数字の途中で切らない） */
function withBreaks(label: string): ReactNode[] {
  const out: ReactNode[] = []
  let part = ''
  for (const ch of label) {
    part += ch
    if (ch === '〜' || ch === '年') {
      out.push(part, <wbr key={out.length} />)
      part = ''
    }
  }
  if (part) out.push(part)
  return out
}

const MemoryRow = memo(function MemoryRow({
  archive,
  row,
  rowIndex,
  reorder,
  dimmed,
  focused,
  selected,
  labels,
  onReorderTap,
  startDrag,
}: {
  archive: Archive
  row: Extract<Row, { kind: 'item' }>
  rowIndex: number
  reorder: boolean
  dimmed: boolean
  focused: boolean
  selected: boolean
  labels: Id[]
  onReorderTap: (id: Id) => void
  startDrag: (e: React.PointerEvent<HTMLElement>, id: Id) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const visible = useInView(ref)
  const memory = archive.memoryById.get(row.id)!
  const item = archive.layout.items.get(row.id)!
  const songs = archive.songsByMemory.get(row.id) ?? []
  const music = songs[0] ? archive.musicById.get(songs[0].musicId) : null
  // 2曲目以降（曲名の下に小さなジャケットで並べる）
  const others = songs
    .slice(1)
    .map((l) => archive.musicById.get(l.musicId))
    .filter((m) => m !== undefined)
  // 代表曲のジャケットの色でカードを彩る（画面に入ってから計算。なければ季節の色）
  const color = useArtworkColor(music, visible)
  const cover = coverPhotoOf(archive, memory)
  const exact = memory.date.start.p === 'day' && !memory.date.end && !memory.date.start.approx
  const contextYear = row.zone.type === 'year' ? row.zone.year : undefined
  // 冬の帯の中では、帯の見出しに年があるので「冬」だけにする
  const dateLabel =
    row.zone.type === 'band' && isSingleWinter(memory.date)
      ? `冬${memory.date.start.approx ? '頃' : ''}`
      : formatFuzzyDate(memory.date, contextYear)
  const sameUnit = item.unitMembers.length > 1

  const content = (
    <>
      {/* 日付は時間軸の左に表示する（カードと同じリンクの中なので、押すと詳細へ） */}
      <span className={s.when}>
        <span className={s.whenDate}>{withBreaks(dateLabel)}</span>
        {(sameUnit || !item.isAuto) && (
          <span className={s.whenMarks}>
            {!item.isAuto && <span className={s.manual} title="表示位置を手動で調整しています" aria-label="位置を手動で調整済み" />}
            {sameUnit && <span className={s.same}>同時期</span>}
          </span>
        )}
      </span>
      <span className={s.cardMain}>
        <Artwork music={music} size={48} />
        <span className={s.cardText}>
          <span className={s.cardTitle}>{memory.title}</span>
          {music ? (
            <span className={s.cardSong}>
              {music.title}
              {music.artist && <span className={s.cardArtist}>{music.artist}</span>}
              {songs.length > 1 && <span className={s.more}>ほか{songs.length - 1}曲</span>}
            </span>
          ) : (
            <span className={s.noSong}>曲未設定</span>
          )}
          {labels.length > 0 && (
            <span className={s.labels}>
              {labels.slice(0, 2).map((g) => (
                <span key={g} className={s.label}>
                  {archive.groupById.get(g)?.name}
                </span>
              ))}
              {labels.length > 2 && <span className={s.label}>+{labels.length - 2}</span>}
            </span>
          )}
        </span>
        {cover && <PhotoThumb photo={cover} size={56} className={s.cover} />}
      </span>
      {others.length > 0 && (
        // 曲数は「ほか○曲」で読み上げるので、ジャケットの列は読み上げない
        <span className={s.moreSongs} aria-hidden="true">
          {others.slice(0, MORE_SONGS).map((m) => (
            <Artwork key={m.id} music={m} size={28} />
          ))}
          {others.length > MORE_SONGS && <span className={s.moreCount}>+{others.length - MORE_SONGS}</span>}
        </span>
      )}
    </>
  )

  return (
    <div
      ref={ref}
      className={s.item}
      data-row={rowIndex}
      data-card
      data-memory-id={row.id}
      data-dimmed={dimmed || undefined}
      data-focused={focused || undefined}
      style={
        {
          ...(row.spacing ? { marginTop: row.spacing } : {}),
          ...(color ? { '--c-tone': color.tone, '--c-wash': color.wash } : {}),
        } as CSSProperties
      }
    >
      <span className={s.dot} data-exact={exact || undefined} aria-hidden="true" />
      {reorder ? (
        <button type="button" className={s.cardBody} onClick={() => onReorderTap(row.id)} aria-label={`${memory.title}の位置を調整`}>
          {content}
        </button>
      ) : (
        <Link to={`/memory/${row.id}`} className={s.cardBody} aria-current={selected ? 'page' : undefined}>
          {content}
        </Link>
      )}
      {reorder &&
        (item.unitLocked ? (
          <span
            className={s.locked}
            aria-label={item.locked ? 'ロック中（移動できません）' : '同時期の記録がロック中（移動できません）'}
            title="ロック中"
          >
            <Icon name="lock" size={18} />
          </span>
        ) : (
          <button
            type="button"
            className={s.handle}
            aria-label={`${memory.title}をドラッグして移動`}
            onPointerDown={(e) => startDrag(e, row.id)}
            onContextMenu={(e) => e.preventDefault()}
          >
            <Icon name="grip" size={20} />
          </button>
        ))}
    </div>
  )
})

/** 挿入位置のプレビュー・つかんでいるカード・移動先の説明 */
function DragIndicator({ archive }: { archive: Archive }) {
  const view = useDragView()
  if (!view) return null
  const memory = archive.memoryById.get(view.id)
  const slot = view.slot
  const ok = Boolean(slot?.enabled)
  return (
    <>
      {view.indicatorTop !== null && (
        <div className={s.indicator} data-invalid={!ok || undefined} style={{ top: view.indicatorTop }}>
          <span>{ok ? 'ここに移動' : '置けません'}</span>
        </div>
      )}
      {createPortal(
        <>
          <div
            className={s.ghost}
            style={{ top: view.clientY - view.grabOffset, left: view.cardLeft, width: view.cardWidth }}
            aria-hidden="true"
          >
            <span className={s.dateLabel}>{memory ? formatFuzzyDate(memory.date) : ''}</span>
            <span className={s.cardTitle}>{memory?.title}</span>
          </div>
          <div className={s.dragInfo} data-invalid={!ok || undefined} role="status" aria-live="polite">
            {slot ? (ok ? <>移動先：{describeSlot(archive, slot)}</> : slotReason(archive, view.id, slot)) : '移動先を選んでください'}
            <span className={s.dragHint}>指を離すと移動します。日付は変わりません。</span>
          </div>
        </>,
        document.body,
      )}
    </>
  )
}
