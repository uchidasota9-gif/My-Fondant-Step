/**
 * 入力途中の内容の自動保存（下書き）。
 * - 入力が止まって 0.4 秒後に保存する
 * - 保存を待っている間に画面を離れる・アプリを閉じる・バックグラウンドに回したときは、すぐ保存する
 * - 保存・破棄の処理を始めたら stop() で止める（保存後に下書きが復活しないように）
 */
import { useCallback, useEffect, useRef } from 'react'
import { db } from '../../db/db'
import { saveDraft } from '../../db/repo'
import type { Draft } from '../../domain/types'

export function useDraftAutosave<T>({
  draftId,
  kind,
  value,
  dirty,
  onError,
}: {
  draftId: string
  kind: Draft['kind']
  value: T | null
  dirty: boolean
  onError?: () => void
}) {
  const stopped = useRef(false)
  const timer = useRef<number | undefined>(undefined)
  const pending = useRef<T | null>(null)
  const errorRef = useRef(onError)
  useEffect(() => {
    errorRef.current = onError
  }, [onError])

  const flush = useCallback(() => {
    window.clearTimeout(timer.current)
    const payload = pending.current
    pending.current = null
    if (payload === null || stopped.current) return
    saveDraft(db, { id: draftId, kind, payload }).catch(() => errorRef.current?.())
  }, [draftId, kind])

  // 入力が止まってから保存する
  useEffect(() => {
    if (value === null || !dirty || stopped.current) return
    pending.current = value
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(flush, 400)
  }, [value, dirty, flush])

  // 画面を離れる・閉じる・バックグラウンドに回すときは、保存を待っている内容をすぐ保存する
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onHide)
      flush()
    }
  }, [flush])

  /** 保存・破棄を始めるときに呼ぶ */
  const stop = useCallback(() => {
    stopped.current = true
    pending.current = null
    window.clearTimeout(timer.current)
  }, [])
  /** 保存に失敗したときに呼ぶ（自動保存を再開する） */
  const resume = useCallback(() => {
    stopped.current = false
  }, [])
  return { stop, resume }
}
