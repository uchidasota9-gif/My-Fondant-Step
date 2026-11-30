/** 全画面共通の枠：上部ナビゲーション・季節テーマ・更新の通知 */
import { useEffect, useState } from 'react'
import { Link, NavLink, Outlet, ScrollRestoration } from 'react-router'
import { seasonOfDate } from '../../domain/fuzzyDate'
import { Icon } from '../components/Icon'
import { useSettings } from '../state/settings'
import s from './Layout.module.css'

function useSeasonTheme() {
  const settings = useSettings()
  useEffect(() => {
    if (!settings) return
    const season = settings.seasonTheme === 'auto' ? seasonOfDate() : settings.seasonTheme
    document.documentElement.dataset.season = season
  }, [settings])
}

/** 新しいバージョンが公開されたら知らせる（自動では再読み込みしない） */
function useUpdatePrompt() {
  const [update, setUpdate] = useState<(() => void) | null>(null)
  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
    let cancelled = false
    import('virtual:pwa-register').then(({ registerSW }) => {
      if (cancelled) return
      const updateSW = registerSW({
        onNeedRefresh: () => setUpdate(() => () => updateSW(true)),
      })
    })
    return () => {
      cancelled = true
    }
  }, [])
  return update
}

export function Layout() {
  useSeasonTheme()
  const update = useUpdatePrompt()
  return (
    <>
      <header className={s.nav}>
        <div className={s.navTop}>
          <Link to="/" className={s.brand}>
            Fondant Step
          </Link>
          <div className={s.actions}>
            <Link to="/memory/new" className={s.add} aria-label="思い出を記録する">
              <Icon name="plus" size={18} />
              <span>記録</span>
            </Link>
            <Link to="/settings" className={s.iconLink} aria-label="設定">
              <Icon name="settings" size={20} />
            </Link>
          </div>
        </div>
        <nav className={s.tabs} aria-label="メイン">
          <NavLink to="/" end className={({ isActive }) => (isActive ? s.active : undefined)}>
            年表
          </NavLink>
          <NavLink to="/songs" className={({ isActive }) => (isActive ? s.active : undefined)}>
            曲
          </NavLink>
          <NavLink to="/groups" className={({ isActive }) => (isActive ? s.active : undefined)}>
            グループ
          </NavLink>
          <NavLink to="/search" className={({ isActive }) => (isActive ? s.active : undefined)}>
            <Icon name="search" size={15} />
            検索
          </NavLink>
        </nav>
      </header>
      {update && (
        <div className={s.update} role="status">
          新しいバージョンがあります。
          <button type="button" onClick={update}>
            更新する
          </button>
        </div>
      )}
      <main className={s.main}>
        <Outlet />
      </main>
      <ScrollRestoration />
    </>
  )
}
