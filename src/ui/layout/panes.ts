/**
 * PC の画面（左にメニュー・中央に一覧・右に詳細）で、各画面をどこに表示するかを決める。
 * URL はスマホと同じ。一覧の画面を開くと中央が切り替わり、詳細の画面を開くと右側に表示する。
 */

/** list：中央の一覧 / detail：右側の詳細 / wide：一覧と詳細の場所を使う広い1枚（設定など） */
export type PaneKind = 'list' | 'detail' | 'wide'

/** 左のメニューで選ばれている区分 */
export type Section = 'timeline' | 'songs' | 'groups' | 'search'

const LIST_PATHS = new Set(['/', '/songs', '/groups', '/search'])

const DETAIL_PATTERNS = [
  /^\/memory\/new$/,
  /^\/memory\/[^/]+(\/edit)?$/,
  /^\/songs\/folders\/[^/]+$/,
  /^\/songs\/(?!import$)[^/]+$/,
  /^\/groups\/new$/,
  /^\/groups\/[^/]+(\/edit)?$/,
]

function normalize(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/')) return pathname.slice(0, -1)
  return pathname || '/'
}

export function paneOf(pathname: string): PaneKind {
  const path = normalize(pathname)
  if (LIST_PATHS.has(path)) return 'list'
  if (DETAIL_PATTERNS.some((re) => re.test(path))) return 'detail'
  return 'wide'
}

/** 詳細の画面を直接開いたとき（一覧を開いた履歴がないとき）に中央へ出す一覧 */
export function defaultListFor(pathname: string): string {
  const path = normalize(pathname)
  if (path.startsWith('/songs')) return '/songs'
  if (path.startsWith('/groups')) return '/groups'
  return '/'
}

export function sectionOf(listPathname: string): Section {
  const path = normalize(listPathname)
  if (path === '/songs') return 'songs'
  if (path === '/groups') return 'groups'
  if (path === '/search') return 'search'
  return 'timeline'
}

/** 右側に開いている思い出の ID（新規作成中は null） */
export function memoryIdOf(detailPath: string | null): string | null {
  const m = detailPath?.match(/^\/memory\/([^/]+)(\/edit)?$/)
  return m && m[1] !== 'new' ? decodeURIComponent(m[1]) : null
}

/** 一覧の項目（path）が右側に開いているか。編集中（path/edit）も開いているものとして扱う */
export function isOpenIn(detailPath: string | null, path: string): boolean {
  if (!detailPath) return false
  return detailPath === path || detailPath === `${path}/edit`
}

const EDITOR_PATTERNS = [/^\/memory\/new$/, /^\/memory\/[^/]+\/edit$/, /^\/groups\/new$/, /^\/groups\/[^/]+\/edit$/]

/** 入力・編集の画面か（右側に開いていても「戻る」で取り消して前の画面へ戻れるようにする） */
export function isEditorPath(pathname: string): boolean {
  const path = normalize(pathname)
  return EDITOR_PATTERNS.some((re) => re.test(path))
}

/** 履歴の1項目：その画面の URL と、1つ前の項目（わからなければ null） */
export interface HistoryEntry {
  pathname: string
  prev: string | null
}

/**
 * PC の画面の右側で「戻る」を押したときに、履歴をいくつ戻るか。
 * 1つ前の別の画面が右側に出る画面（詳細など）ならその数、一覧から開いたときなどは 0（「戻る」を出さない）。
 * 保存したあとなどで同じ画面が続いている履歴は飛ばす。
 */
export function paneBackSteps(entries: ReadonlyMap<string, HistoryEntry>, key: string): number {
  const current = entries.get(key)
  if (!current) return 0
  const here = normalize(current.pathname)
  let entry = current
  for (let steps = 1; steps <= 100 && entry.prev !== null; steps++) {
    const prev = entries.get(entry.prev)
    if (!prev) return 0
    if (normalize(prev.pathname) !== here) return paneOf(prev.pathname) === 'detail' ? steps : 0
    entry = prev
  }
  return 0
}
