/**
 * 同期の状態の表示（PC は左のメニューの下、スマホは上の帯）。押すと設定の「同期」へ。
 * 同期を使っていないときは何も出さない。
 */
import { Link } from 'react-router'
import { SYNC_AVAILABLE } from '../../sync/config'
import { indicatorView, useSyncStatus } from '../state/sync'
import { Icon } from './Icon'
import s from './SyncIndicator.module.css'

export function SyncIndicator({ variant }: { variant: 'side' | 'bar' }) {
  return SYNC_AVAILABLE ? <Indicator variant={variant} /> : null
}

function Indicator({ variant }: { variant: 'side' | 'bar' }) {
  const view = indicatorView(useSyncStatus())
  if (!view) return null
  return (
    <Link
      to="/settings#sync"
      className={variant === 'side' ? s.side : s.bar}
      data-tone={view.tone}
      aria-label={`同期：${view.label}`}
      title={view.label}
    >
      <span className={s.icon}>
        <Icon name="cloud" size={variant === 'side' ? 18 : 21} />
        {view.tone === 'warn' && <span className={s.dot} />}
      </span>
      {variant === 'side' && (
        <span className={s.label} aria-hidden="true">
          {view.label}
        </span>
      )}
    </Link>
  )
}
