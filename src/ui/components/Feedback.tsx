/**
 * 通知（トースト）と確認ダイアログ。
 * 通知には「元に戻す」などの操作を1つ付けられる。
 */
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import f from '../styles/forms.module.css'
import s from './Feedback.module.css'

interface ToastInput {
  message: string
  action?: { label: string; onClick: () => void }
  /** 表示時間（ミリ秒） */
  duration?: number
  tone?: 'normal' | 'error'
}

interface ConfirmInput {
  title: string
  message?: ReactNode
  confirmLabel: string
  cancelLabel?: string
  danger?: boolean
}

interface FeedbackApi {
  toast: (t: ToastInput) => void
  confirm: (c: ConfirmInput) => Promise<boolean>
}

const FeedbackContext = createContext<FeedbackApi | null>(null)

export function useFeedback(): FeedbackApi {
  const ctx = useContext(FeedbackContext)
  if (!ctx) throw new Error('FeedbackProvider がありません')
  return ctx
}

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<(ToastInput & { id: number }) | null>(null)
  const [dialog, setDialog] = useState<(ConfirmInput & { resolve: (v: boolean) => void }) | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const counter = useRef(0)

  const showToast = useCallback((t: ToastInput) => {
    counter.current++
    setToast({ ...t, id: counter.current })
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setToast(null), t.duration ?? (t.action ? 7000 : 3500))
  }, [])

  const confirm = useCallback(
    (c: ConfirmInput) => new Promise<boolean>((resolve) => setDialog({ ...c, resolve })),
    [],
  )

  const close = (value: boolean) => {
    dialog?.resolve(value)
    setDialog(null)
  }

  return (
    <FeedbackContext.Provider value={{ toast: showToast, confirm }}>
      {children}
      {createPortal(
        <div className={s.toastRegion} role="status" aria-live="polite">
          {toast && (
            <div key={toast.id} className={`${s.toast} ${toast.tone === 'error' ? s.toastError : ''}`}>
              <span>{toast.message}</span>
              {toast.action && (
                <button
                  type="button"
                  className={s.toastAction}
                  onClick={() => {
                    toast.action!.onClick()
                    setToast(null)
                  }}
                >
                  {toast.action.label}
                </button>
              )}
            </div>
          )}
        </div>,
        document.body,
      )}
      {dialog && <ConfirmDialog dialog={dialog} onClose={close} />}
    </FeedbackContext.Provider>
  )
}

function ConfirmDialog({ dialog, onClose }: { dialog: ConfirmInput; onClose: (v: boolean) => void }) {
  const confirmRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    confirmRef.current?.focus()
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return createPortal(
    <div className={s.backdrop} onClick={() => onClose(false)}>
      <div
        className={s.dialog}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="confirm-title" className={s.dialogTitle}>
          {dialog.title}
        </h2>
        {dialog.message && <div className={s.dialogMessage}>{dialog.message}</div>}
        <div className={s.dialogActions}>
          <button type="button" className={f.button} onClick={() => onClose(false)}>
            {dialog.cancelLabel ?? 'キャンセル'}
          </button>
          <button
            type="button"
            ref={confirmRef}
            className={dialog.danger ? f.danger : f.primary}
            onClick={() => onClose(true)}
          >
            {dialog.confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
