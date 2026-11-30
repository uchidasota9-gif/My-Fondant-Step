/** 詳細・編集画面の見出し（戻る＋タイトル＋操作） */
import type { ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { Icon } from './Icon'
import s from './PageHeader.module.css'

export function PageHeader({ title, fallback = '/', actions }: { title?: string; fallback?: string; actions?: ReactNode }) {
  const navigate = useNavigate()
  const location = useLocation()
  const back = () => {
    // アプリ内の移動で来た場合は戻る。直接開いた場合は一覧へ。
    if (location.key !== 'default') navigate(-1)
    else navigate(fallback)
  }
  return (
    <div className={s.header}>
      <button type="button" className={s.back} onClick={back}>
        <Icon name="back" size={18} />
        <span>戻る</span>
      </button>
      {title && <span className={s.title}>{title}</span>}
      <div className={s.actions}>{actions}</div>
    </div>
  )
}
