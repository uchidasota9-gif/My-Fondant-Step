/** 詳細・編集画面の見出し（戻る＋タイトル＋操作） */
import type { ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { isEditorPath } from '../layout/panes'
import { useSplitView } from '../layout/splitView'
import { Icon } from './Icon'
import s from './PageHeader.module.css'

export function PageHeader({ title, fallback = '/', actions }: { title?: string; fallback?: string; actions?: ReactNode }) {
  const navigate = useNavigate()
  const location = useLocation()
  const view = useSplitView()
  // PC の画面の右側に出ている詳細：一覧は左に見えているので、一覧から開いたときは「戻る」を出さない。
  // 右側で別の詳細から移ってきたときだけ、その詳細へ戻る（入力・編集の画面はこれまでどおり）
  const inPane = view.wide && view.detailPath !== null && !isEditorPath(view.detailPath)
  const back = () => {
    if (inPane) navigate(-view.backSteps)
    // アプリ内の移動で来た場合は戻る。直接開いた場合は一覧へ。
    else if (location.key !== 'default') navigate(-1)
    else navigate(fallback)
  }
  return (
    <div className={s.header}>
      {(!inPane || view.backSteps > 0) && (
        <button type="button" className={s.back} onClick={back}>
          <Icon name="back" size={18} />
          <span>戻る</span>
        </button>
      )}
      {title && <span className={s.title}>{title}</span>}
      <div className={s.actions}>{actions}</div>
    </div>
  )
}
