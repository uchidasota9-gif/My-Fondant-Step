/** PC の画面の左側：記録する・各一覧・年へ移動・同期の状態・設定 */
import { Link, useNavigate } from 'react-router'
import { yearIndex } from '../../domain/timelineRows'
import { Icon } from '../components/Icon'
import { SyncIndicator } from '../components/SyncIndicator'
import { TestBadge } from '../components/TestBadge'
import { useArchive } from '../state/archive'
import type { Section } from './panes'
import s from './Sidebar.module.css'

const SECTIONS: { section: Section; to: string; label: string }[] = [
  { section: 'timeline', to: '/', label: '年表' },
  { section: 'songs', to: '/songs', label: '曲' },
  { section: 'groups', to: '/groups', label: 'グループ' },
  { section: 'search', to: '/search', label: '検索' },
]

export function Sidebar({
  section,
  timelineShown,
  settingsOpen,
  update,
}: {
  /** 中央に出している一覧の区分（設定などを開いているときは null） */
  section: Section | null
  /** 中央に年表が出ているか（出ていれば、年へ移動は画面を切り替えずにスクロールだけする） */
  timelineShown: boolean
  settingsOpen: boolean
  update: (() => void) | null
}) {
  const archive = useArchive()
  const navigate = useNavigate()
  const years = archive ? yearIndex(archive.rows) : []

  const jump = (kind: 'year' | 'band', year: number) => {
    if (timelineShown) {
      document.getElementById(`${kind}-${year}`)?.scrollIntoView({ block: 'start' })
    } else {
      navigate(`/?jump=${kind}-${year}`)
    }
  }

  return (
    <aside className={s.side}>
      <Link to="/" className={s.brand}>
        Fondant Step
        <TestBadge />
      </Link>
      <Link to="/memory/new" className={s.add}>
        <Icon name="plus" size={17} />
        記録する
      </Link>
      <nav className={s.menu} aria-label="メイン">
        {SECTIONS.map((item) => (
          <Link key={item.section} to={item.to} aria-current={section === item.section ? 'page' : undefined}>
            {item.section === 'search' && <Icon name="search" size={16} />}
            {item.label}
          </Link>
        ))}
      </nav>
      {years.length > 0 && (
        <nav className={s.years} aria-label="年へ移動">
          <span className={s.yearsLabel}>年へ移動</span>
          <ul>
            {years.map((y) => (
              <li key={`${y.kind}-${y.year}`}>
                <button type="button" data-kind={y.kind} onClick={() => jump(y.kind, y.year)}>
                  <span>{y.label}</span>
                  <span className={s.count}>{y.count}件</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
      )}
      <div className={s.foot}>
        {update && (
          <div className={s.update} role="status">
            新しいバージョンがあります。
            <button type="button" onClick={update}>
              更新する
            </button>
          </div>
        )}
        <SyncIndicator variant="side" />
        <Link to="/settings" className={s.settings} aria-current={settingsOpen ? 'page' : undefined}>
          <Icon name="settings" size={18} />
          設定
        </Link>
      </div>
    </aside>
  )
}
