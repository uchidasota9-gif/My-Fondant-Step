/**
 * 並び替えモードのドラッグ操作（Pointer Events による自作）。
 *
 * 誤操作を防ぐための仕組み：
 * - 専用ハンドル（touch-action: none）からしか始まらない。カードの他の部分ではスクロールできる
 * - 4px 以上動かすまではドラッグを始めない（タップでは動かない）
 * - 移動先はハンドルを離すまで確定せず、無効な位置（日付の範囲外など）では何も起きない
 * - ドラッグ中は画面の上下端で自動スクロールする
 *
 * 描画の頻度を抑えるため、ドラッグ中の状態は小さなストアに置き、オーバーレイだけが再描画する。
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { computeSlots, type Slot } from '../../domain/reorder'
import type { Id } from '../../domain/types'
import type { Archive } from '../state/archive'

export interface DragView {
  id: Id
  clientY: number
  /** ハンドルを押した位置からカード上端までの距離 */
  grabOffset: number
  cardLeft: number
  cardWidth: number
  /** タイムライン内での挿入位置の表示（px） */
  indicatorTop: number | null
  slot: Slot | null
}

type Listener = () => void
let view: DragView | null = null
const listeners = new Set<Listener>()
function setView(v: DragView | null) {
  view = v
  listeners.forEach((l) => l())
}
export function useDragView(): DragView | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => view,
  )
}

const START_THRESHOLD = 4
const EDGE = 96
const BOTTOM_RESERVE = 96

interface Session {
  id: Id
  pointerId: number
  startY: number
  started: boolean
  slots: Slot[]
  slotYs: number[]
  containerTop: number
  grabOffset: number
  cardLeft: number
  cardWidth: number
  clientY: number
  target: number | null
  raf: number | null
}

interface Deps {
  archive: Archive | null
  container: HTMLElement | null
  onDrop: (id: Id, slot: Slot) => void
}

export class DragController {
  private session: Session | null = null
  deps: Deps = { archive: null, container: null, onDrop: () => {} }
  enabled = false

  start = (e: React.PointerEvent<HTMLElement>, id: Id) => {
    if (!this.enabled || this.session) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.preventDefault()
    const card = e.currentTarget.closest<HTMLElement>('[data-card]')
    const rect = card?.getBoundingClientRect()
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // 古いブラウザでは無視してよい
    }
    this.session = {
      id,
      pointerId: e.pointerId,
      startY: e.clientY,
      started: false,
      slots: [],
      slotYs: [],
      containerTop: 0,
      grabOffset: rect ? e.clientY - rect.top : 20,
      cardLeft: rect?.left ?? 0,
      cardWidth: rect?.width ?? 300,
      clientY: e.clientY,
      target: null,
      raf: null,
    }
    window.addEventListener('pointermove', this.onMove, { passive: false })
    window.addEventListener('pointerup', this.onUp)
    window.addEventListener('pointercancel', this.onCancel)
    window.addEventListener('keydown', this.onKey)
  }

  cancel = () => this.finish(false)

  private onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') this.finish(false)
  }

  private onMove = (e: PointerEvent) => {
    const s = this.session
    if (!s || e.pointerId !== s.pointerId) return
    e.preventDefault()
    s.clientY = e.clientY
    if (!s.started) {
      if (Math.abs(e.clientY - s.startY) < START_THRESHOLD) return
      const arch = this.deps.archive
      if (!arch) return this.finish(false)
      s.started = true
      s.slots = computeSlots(arch.rows, arch.layout, s.id)
      this.measure(s, arch)
      document.body.classList.add('is-dragging')
      for (const memberId of arch.layout.items.get(s.id)?.unitMembers ?? [s.id]) {
        document.querySelector(`[data-memory-id="${CSS.escape(memberId)}"]`)?.setAttribute('data-dragging', '')
      }
      s.raf = requestAnimationFrame(this.autoScroll)
    }
    this.update()
  }

  private onUp = (e: PointerEvent) => {
    if (this.session && e.pointerId === this.session.pointerId) this.finish(true)
  }

  private onCancel = (e: PointerEvent) => {
    if (this.session && e.pointerId === this.session.pointerId) this.finish(false)
  }

  private finish(drop: boolean) {
    const s = this.session
    this.session = null
    window.removeEventListener('pointermove', this.onMove)
    window.removeEventListener('pointerup', this.onUp)
    window.removeEventListener('pointercancel', this.onCancel)
    window.removeEventListener('keydown', this.onKey)
    document.body.classList.remove('is-dragging')
    document.querySelectorAll('[data-dragging]').forEach((el) => el.removeAttribute('data-dragging'))
    if (s?.raf) cancelAnimationFrame(s.raf)
    setView(null)
    if (drop && s?.started && s.target !== null) {
      const slot = s.slots[s.target]
      if (slot.enabled) this.deps.onDrop(s.id, slot)
    }
  }

  /** 各スロット（挿入位置）の画面上の位置を測る */
  private measure(s: Session, arch: Archive) {
    const root = this.deps.container
    if (!root) return
    const exclude = new Set(arch.layout.items.get(s.id)?.unitMembers ?? [s.id])
    const rowEls = new Map<number, HTMLElement>()
    root.querySelectorAll<HTMLElement>('[data-row]').forEach((el) => rowEls.set(Number(el.dataset.row), el))
    const docTop = (el: HTMLElement) => el.getBoundingClientRect().top + window.scrollY
    const docBottom = (el: HTMLElement) => el.getBoundingClientRect().bottom + window.scrollY
    const isExcluded = (i: number) => {
      const r = arch.rows[i]
      return r?.kind === 'item' && exclude.has(r.id)
    }
    const nextVisible = (from: number) => {
      for (let i = from + 1; i < arch.rows.length; i++) if (!isExcluded(i)) return i
      return -1
    }
    s.containerTop = docTop(root)
    s.slotYs = s.slots.map((slot) => {
      if (slot.intoGap) {
        const el = rowEls.get(slot.afterRow)
        return el ? (docTop(el) + docBottom(el)) / 2 : 0
      }
      const prevEl = slot.afterRow >= 0 ? rowEls.get(slot.afterRow) : undefined
      const nextIdx = nextVisible(slot.afterRow)
      const nextEl = nextIdx >= 0 ? rowEls.get(nextIdx) : undefined
      // 冬の帯の見出しの直後は、帯の見出し（section）の上端ではなく見出し文字の下に置く
      const prevBottom = prevEl ? (prevEl.tagName === 'SECTION' ? docTop(prevEl) + 40 : docBottom(prevEl)) : null
      if (prevBottom !== null && nextEl) return (prevBottom + docTop(nextEl)) / 2
      if (prevBottom !== null) return prevBottom + 10
      if (nextEl) return docTop(nextEl) - 10
      return s.containerTop
    })
  }

  private update() {
    const s = this.session
    if (!s || !s.started) return
    const y = s.clientY + window.scrollY
    let best = -1
    let bestDist = Infinity
    s.slotYs.forEach((sy, i) => {
      const d = Math.abs(sy - y)
      if (d < bestDist) {
        bestDist = d
        best = i
      }
    })
    s.target = best >= 0 ? best : null
    setView({
      id: s.id,
      clientY: s.clientY,
      grabOffset: s.grabOffset,
      cardLeft: s.cardLeft,
      cardWidth: s.cardWidth,
      indicatorTop: s.target !== null ? s.slotYs[s.target] - s.containerTop : null,
      slot: s.target !== null ? s.slots[s.target] : null,
    })
  }

  private autoScroll = () => {
    const s = this.session
    if (!s || !s.started) return
    const h = window.innerHeight
    let dy = 0
    if (s.clientY < EDGE) dy = -Math.ceil((EDGE - s.clientY) / 5)
    else if (s.clientY > h - EDGE - BOTTOM_RESERVE) dy = Math.ceil((s.clientY - (h - EDGE - BOTTOM_RESERVE)) / 5)
    if (dy) {
      window.scrollBy(0, Math.max(-24, Math.min(24, dy)))
      this.update()
    }
    s.raf = requestAnimationFrame(this.autoScroll)
  }
}

export function useReorderDrag({
  archive,
  container,
  enabled,
  onDrop,
}: {
  archive: Archive | null
  container: React.RefObject<HTMLElement | null>
  enabled: boolean
  onDrop: (id: Id, slot: Slot) => void
}): DragController {
  const [controller] = useState(() => new DragController())
  const containerRef = useRef(container)
  useEffect(() => {
    controller.deps = { archive, container: containerRef.current.current, onDrop }
    controller.enabled = enabled
    if (!enabled) controller.cancel()
  }, [controller, archive, onDrop, enabled])
  useEffect(() => () => controller.cancel(), [controller])
  return controller
}
