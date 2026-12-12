/**
 * 曲の選択モード（曲の一覧・フォルダ）。
 * 「選択」を押すと、曲を1タップで選べるようになり、下の帯から選んだ曲をまとめて操作できる。
 * 操作の対象は、いま画面に出ている曲のうち選んだものだけ（絞り込みで隠れた曲は対象にしない）。
 */
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import type { Music } from '../../domain/types'
import f from '../styles/forms.module.css'
import s from './SongSelection.module.css'

export interface SongSelection {
  active: boolean
  /** いま画面に出ている曲のうち、選んだ曲（画面の順） */
  picked: Music[]
  allPicked: boolean
  isPicked: (id: string) => boolean
  toggle: (id: string) => void
  start: () => void
  stop: () => void
  pickAll: () => void
  clear: () => void
}

export function useSongSelection(visible: Music[]): SongSelection {
  const [active, setActive] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const picked = visible.filter((m) => selected.has(m.id))
  return {
    active,
    picked,
    allPicked: visible.length > 0 && picked.length === visible.length,
    isPicked: (id) => selected.has(id),
    toggle: (id) =>
      setSelected((cur) => {
        const next = new Set(cur)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      }),
    start: () => {
      setSelected(new Set())
      setActive(true)
    },
    stop: () => {
      setActive(false)
      setSelected(new Set())
    },
    pickAll: () => setSelected(new Set(visible.map((m) => m.id))),
    clear: () => setSelected(new Set()),
  }
}

/** 一覧の見出しの横に置くボタン（「選択」／「すべて選択」「完了」） */
export function SelectionButtons({ selection }: { selection: SongSelection }) {
  if (!selection.active) {
    return (
      <button type="button" className={`${f.button} ${f.small}`} onClick={selection.start}>
        選択
      </button>
    )
  }
  return (
    <span className={s.headButtons}>
      <button type="button" className={`${f.ghost} ${f.small}`} onClick={selection.allPicked ? selection.clear : selection.pickAll}>
        {selection.allPicked ? '選択を解除' : 'すべて選択'}
      </button>
      <button type="button" className={`${f.primary} ${f.small}`} onClick={selection.stop}>
        完了
      </button>
    </span>
  )
}

/** 選択モードの1曲（押すたびに選ぶ・外す） */
export function SelectableSong({ picked, onToggle, children }: { picked: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <button type="button" role="checkbox" aria-checked={picked} className={s.pick} data-picked={picked || undefined} onClick={onToggle}>
      <span className={s.mark} aria-hidden="true">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
      </span>
      {children}
    </button>
  )
}

// ── お知らせ（トースト）が帯に重ならないようにする ──
// 帯が画面の下の端にあるとき（下にお知らせを出す余白がないとき）は、お知らせを帯の上に出す。
// PC では一覧と詳細の両方に帯が出ることがあるため、出ている帯をすべて見て決める。
const bars = new Set<HTMLElement>()
let frame = 0
const TOAST_ROOM = 96

function placeToast() {
  frame = 0
  const vh = window.innerHeight
  let lift = 0
  for (const el of bars) {
    const r = el.getBoundingClientRect()
    if (r.height === 0 || r.top >= vh) continue
    if (vh - r.bottom < TOAST_ROOM) lift = Math.max(lift, vh - r.top + 10)
  }
  const root = document.documentElement
  if (lift) root.style.setProperty('--toast-bottom', `${Math.round(lift)}px`)
  else root.style.removeProperty('--toast-bottom')
}

function schedule() {
  if (!frame) frame = requestAnimationFrame(placeToast)
}

/** 選んだ曲への操作を並べる帯（画面の下に固定） */
export function SelectionBar({ selection, children }: { selection: SongSelection; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (!bars.size) {
      // 一覧（ページ全体）と、PC の詳細の欄のどちらのスクロールでも位置を測り直す
      window.addEventListener('scroll', schedule, { passive: true, capture: true })
      window.addEventListener('resize', schedule)
    }
    bars.add(el)
    const observer = new ResizeObserver(schedule)
    observer.observe(el)
    observer.observe(document.body)
    placeToast()
    return () => {
      observer.disconnect()
      bars.delete(el)
      if (!bars.size) {
        window.removeEventListener('scroll', schedule, { capture: true })
        window.removeEventListener('resize', schedule)
      }
      placeToast()
    }
  }, [])
  const count = selection.picked.length
  return (
    <div ref={ref} className={s.bar} role="toolbar" aria-label="選んだ曲の操作">
      <p className={s.count} aria-live="polite">
        {count ? `${count}曲を選択中` : '曲をタップして選んでください'}
      </p>
      <div className={s.actions}>{children}</div>
    </div>
  )
}
