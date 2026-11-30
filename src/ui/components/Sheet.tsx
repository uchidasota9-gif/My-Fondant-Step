/** 下から出るシート。入力途中の画面の上に重ねて使うので、元の画面の内容は消えない。 */
import { type ReactNode, useEffect, useId } from 'react'
import { createPortal } from 'react-dom'
import s from './Sheet.module.css'

export function Sheet({
  open,
  onClose,
  title,
  children,
  footer,
  tall,
}: {
  open: boolean
  onClose: () => void
  title: string
  children: ReactNode
  footer?: ReactNode
  tall?: boolean
}) {
  const titleId = useId()
  useEffect(() => {
    if (!open) return
    document.body.classList.add('has-sheet')
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.classList.remove('has-sheet')
      window.removeEventListener('keydown', onKey)
    }
  }, [open, onClose])
  if (!open) return null
  return createPortal(
    <div className={s.backdrop} onClick={onClose}>
      <section
        className={`${s.sheet} ${tall ? s.tall : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
      >
        <header className={s.header}>
          <h2 id={titleId} className={s.title}>
            {title}
          </h2>
          <button type="button" className={s.close} onClick={onClose}>
            閉じる
          </button>
        </header>
        <div className={s.body}>{children}</div>
        {footer && <footer className={s.footer}>{footer}</footer>}
      </section>
    </div>,
    document.body,
  )
}
