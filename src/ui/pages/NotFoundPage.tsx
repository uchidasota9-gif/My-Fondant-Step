import { Link } from 'react-router'
import f from '../styles/forms.module.css'

export function NotFoundPage() {
  return (
    <div style={{ padding: '40px var(--page-x)', display: 'grid', gap: 16, justifyItems: 'start' }}>
      <p>このページは見つかりません。</p>
      <Link to="/" className={f.button}>
        年表へ戻る
      </Link>
    </div>
  )
}
