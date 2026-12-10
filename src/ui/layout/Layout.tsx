/**
 * 全画面共通の枠：季節テーマ・更新の通知。
 * - スマホなど幅の狭い画面：上部ナビゲーション＋1列（これまでどおり）
 * - PC など幅の広い画面：左にメニュー、中央に一覧、右に詳細（URL はスマホと同じ）
 */
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Link,
  type Location,
  NavigationType,
  NavLink,
  Outlet,
  parsePath,
  ScrollRestoration,
  useLocation,
  useNavigationType,
} from 'react-router'
import { seasonOfDate } from '../../domain/fuzzyDate'
import { Icon } from '../components/Icon'
import { SyncIndicator } from '../components/SyncIndicator'
import { TestBadge } from '../components/TestBadge'
import { TimelinePage } from '../pages/TimelinePage'
import { useSettings } from '../state/settings'
import s from './Layout.module.css'
import { defaultListFor, type HistoryEntry, paneBackSteps, paneOf, type Section, sectionOf } from './panes'
import { Sidebar } from './Sidebar'
import { ListLocationProvider, NARROW_VIEW, type SplitView, SplitViewProvider, useMediaQuery, WIDE_QUERY } from './splitView'

const SongsPage = lazy(() => import('../pages/SongsPages').then((m) => ({ default: m.SongsPage })))
const GroupsPage = lazy(() => import('../pages/GroupsPages').then((m) => ({ default: m.GroupsPage })))
const SearchPage = lazy(() => import('../pages/SearchPage').then((m) => ({ default: m.SearchPage })))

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

function listLocationOf(path: string): Location {
  const { pathname = '/', search = '', hash = '' } = parsePath(path)
  return { pathname, search, hash, state: null, key: 'list' }
}

/** 詳細へ移動するときに、中央の一覧を指定できる（例：「タイムラインで見る」） */
function requestedList(state: unknown): string | null {
  const list = (state as { listPath?: unknown } | null)?.listPath
  if (typeof list !== 'string') return null
  return paneOf(parsePath(list).pathname ?? '/') === 'list' ? list : null
}

/** 画面を移るたびに覚えておくこと */
interface Trail {
  /** いま表示している履歴の項目 */
  key: string
  /** PC の画面で中央に出す一覧：一覧を開いたらそれ、詳細を開いている間は直前の一覧のまま */
  lastList: Location | null
  /**
   * 履歴の各項目について、1つ前の項目（PC の画面の右側の「戻る」の行き先を決めるため）。
   * 新しく開いた画面は直前の画面の次、置き換えた画面は置き換え前と同じ位置になる。
   * このページを開く前の項目（開き直したあとにブラウザの「戻る」で着いたときなど）は 1つ前がわからない（null）。
   */
  entries: ReadonlyMap<string, HistoryEntry>
}

function follow(trail: Trail | null, location: Location, type: NavigationType): Trail {
  const entries = new Map(trail?.entries)
  if (!entries.has(location.key)) {
    const before = trail?.key ?? null
    let prev: string | null = null
    if (type === NavigationType.Push) prev = before
    else if (type === NavigationType.Replace && before !== null) prev = entries.get(before)?.prev ?? null
    entries.set(location.key, { pathname: location.pathname, prev })
  }
  const kind = paneOf(location.pathname)
  const requested = kind === 'detail' ? requestedList(location.state) : null
  const lastList = kind === 'list' ? location : requested ? listLocationOf(requested) : (trail?.lastList ?? null)
  return { key: location.key, lastList, entries }
}

/** 画面を移るたびに Trail を更新する（描画中に前回と比べて更新する、React の書き方） */
function useTrail(location: Location): Trail {
  const type = useNavigationType()
  const [trail, setTrail] = useState(() => follow(null, location, type))
  if (trail.key === location.key) return trail
  const next = follow(trail, location, type)
  setTrail(next)
  return next
}

export function Layout() {
  useSeasonTheme()
  const update = useUpdatePrompt()
  const wide = useMediaQuery(WIDE_QUERY)
  const location = useLocation()
  const kind = paneOf(location.pathname)
  const trail = useTrail(location)
  const listLocation = kind === 'list' ? location : (trail.lastList ?? listLocationOf(defaultListFor(location.pathname)))

  // PC の画面では、詳細を開いても中央の一覧のスクロール位置を保つ（一覧ごとに位置を覚える）。
  // 位置の保存・復元は画面が切り替わる前に行われるので、表示済みの一覧を使う
  const shownList = useRef<Location | null>(null)
  useLayoutEffect(() => {
    shownList.current = trail.lastList
  }, [trail.lastList])
  const wideScrollKey = useCallback((loc: Location) => {
    if (paneOf(loc.pathname) === 'detail') return shownList.current?.pathname ?? defaultListFor(loc.pathname)
    return loc.pathname
  }, [])

  const section = wide && kind !== 'wide' ? sectionOf(listLocation.pathname) : null
  const detailPath = wide && kind === 'detail' ? location.pathname : null
  const view: SplitView = wide
    ? {
        wide: true,
        detailPath,
        detailHref: detailPath ? detailPath + location.search : null,
        listSection: section,
        backSteps: detailPath ? paneBackSteps(trail.entries, location.key) : 0,
      }
    : NARROW_VIEW
  const frame: Frame = !wide ? 'narrow' : kind === 'wide' ? 'page' : kind === 'detail' ? 'pane' : 'placeholder'

  // スマホと PC の画面は同じ形の木にして、画面の本体（ContentFrame）をいつも同じ位置に置く
  return (
    <SplitViewProvider value={view}>
      <div className={wide ? s.wide : s.narrow}>
        {wide ? (
          <Sidebar section={section} timelineShown={section === 'timeline'} settingsOpen={location.pathname === '/settings'} update={update} />
        ) : (
          <NarrowNav update={update} />
        )}
        {section ? (
          <main className={s.listPane}>
            <ListLocationProvider value={listLocation}>
              <Suspense fallback={<p className={s.loading}>読み込んでいます…</p>}>
                <ListPage section={section} />
              </Suspense>
            </ListLocationProvider>
          </main>
        ) : null}
        <ContentFrame frame={frame} pathname={location.pathname} section={section ?? 'timeline'} />
      </div>
      <ScrollRestoration getKey={wide ? wideScrollKey : undefined} />
    </SplitViewProvider>
  )
}

/** PC の画面の中央：一覧（URL のパラメータは ListLocationProvider の URL から読む） */
function ListPage({ section }: { section: Section }) {
  switch (section) {
    case 'songs':
      return <SongsPage />
    case 'groups':
      return <GroupsPage />
    case 'search':
      return <SearchPage />
    default:
      return <TimelinePage />
  }
}

const PLACEHOLDER: Record<Section, string> = {
  timeline: '年表の思い出を選ぶと、ここに表示されます。',
  songs: '曲やフォルダを選ぶと、ここに表示されます。',
  groups: 'グループを選ぶと、ここに表示されます。',
  search: '検索結果から思い出を選ぶと、ここに表示されます。',
}

/**
 * 画面の本体の枠。
 * - narrow：スマホなど幅の狭い画面（これまでどおり。枠の要素は見た目に影響しない）
 * - pane：PC の画面の右側の詳細・入力（中央の一覧とは別にスクロールする）
 * - placeholder：PC の画面で、右側にまだ何も開いていないとき
 * - page：PC の画面で、一覧と詳細の場所を使う広い1枚（設定など）
 */
type Frame = 'narrow' | 'pane' | 'placeholder' | 'page'

const FRAME_CLASS: Record<Frame, { outer: string; inner: string }> = {
  narrow: { outer: s.main, inner: s.mainInner },
  pane: { outer: s.detailPane, inner: s.detailInner },
  placeholder: { outer: s.detailPane, inner: s.fill },
  page: { outer: s.widePage, inner: s.wideInner },
}

/**
 * 画面の本体（詳細・入力・設定など）。スマホと PC の画面で同じ位置に置くので、
 * 入力中にウィンドウの幅が変わって並べ方が切り替わっても、画面が作り直されず入力内容もそのまま残る
 */
function ContentFrame({ frame, pathname, section }: { frame: Frame; pathname: string; section: Section }) {
  const ref = useRef<HTMLElement>(null)
  const inPane = frame === 'pane' || frame === 'placeholder'
  // PC の画面の右側：別の詳細を開いたら先頭から表示する
  useLayoutEffect(() => {
    if (inPane) ref.current?.scrollTo?.(0, 0)
  }, [pathname, inPane])
  const { outer, inner } = FRAME_CLASS[frame]
  return (
    <section ref={ref} className={outer} role={inPane ? undefined : 'main'} aria-label={inPane ? '詳細' : undefined}>
      <div className={inner}>{frame === 'placeholder' ? <p className={s.placeholder}>{PLACEHOLDER[section]}</p> : <Outlet />}</div>
    </section>
  )
}

/** スマホなど幅の狭い画面の上部（これまでどおり） */
function NarrowNav({ update }: { update: (() => void) | null }) {
  return (
    <>
      <header className={s.nav}>
        <div className={s.navTop}>
          <Link to="/" className={s.brand}>
            Fondant Step
            <TestBadge />
          </Link>
          <div className={s.actions}>
            <Link to="/memory/new" className={s.add} aria-label="思い出を記録する">
              <Icon name="plus" size={18} />
              <span>記録</span>
            </Link>
            <SyncIndicator variant="bar" />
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
    </>
  )
}
