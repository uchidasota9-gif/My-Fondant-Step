/** PC の画面（一覧と詳細を並べる）かどうかと、右側に開いている画面を伝える */
import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from 'react'
import { type Location, useLocation, useNavigate } from 'react-router'
import { isOpenIn, type Section } from './panes'

/** この幅以上で PC の画面にする（Windows の 1366×768・125% 表示でも入るように） */
export const WIDE_QUERY = '(min-width: 1000px)'

export interface SplitView {
  wide: boolean
  /** 右側に開いている画面の URL のパス部分（開いていなければ null） */
  detailPath: string | null
  /** 右側に開いている画面の URL（? 以降を含む。開いていなければ null） */
  detailHref: string | null
  /** 中央に出している一覧の区分（PC の画面で、設定などを開いているときは null） */
  listSection: Section | null
  /** 右側の「戻る」で戻る履歴の数（0 なら右側に戻る先がないので「戻る」を出さない） */
  backSteps: number
}

export const NARROW_VIEW: SplitView = { wide: false, detailPath: null, detailHref: null, listSection: null, backSteps: 0 }

const SplitViewContext = createContext<SplitView>(NARROW_VIEW)

export const SplitViewProvider = SplitViewContext.Provider

/** PC の画面で、中央の一覧に出している画面の URL（スマホの画面などでは null：いまの URL を使う） */
const ListLocationContext = createContext<Location | null>(null)

export const ListLocationProvider = ListLocationContext.Provider

export function useSplitView(): SplitView {
  return useContext(SplitViewContext)
}

/** 一覧の項目に付ける aria-current（PC の画面で、右側に開いているとき 'page'） */
export function currentIn(view: SplitView, path: string): 'page' | undefined {
  return view.wide && isOpenIn(view.detailPath, path) ? 'page' : undefined
}

/** 一覧の項目が、いま右側に開いているか（PC の画面のときだけ true） */
export function useOpenInDetail(path: string): boolean {
  const view = useSplitView()
  return view.wide && isOpenIn(view.detailPath, path)
}

type NavigateOptions = { replace?: boolean }

/**
 * 中央の一覧を切り替える（一覧の URL を開く）。
 * PC の画面で右側に詳細を開いているときは、詳細を開いたまま中央の一覧だけを切り替える。
 * それ以外（スマホの画面など）は、これまでどおりその URL へ移動する。
 */
export function useShowList(): (listPath: string, options?: NavigateOptions) => void {
  const navigate = useNavigate()
  const { wide, detailHref } = useSplitView()
  return useCallback(
    (listPath: string, options?: NavigateOptions) => {
      if (wide && detailHref) navigate(detailHref, { replace: true, state: { listPath } })
      else navigate(listPath, options)
    },
    [navigate, wide, detailHref],
  )
}

/**
 * 一覧の画面の URL パラメータ（検索語・強調表示など）。useSearchParams と同じように使える。
 * PC の画面で右側に詳細を開いているときは、詳細を開いたまま一覧だけを更新する（入力のたびに詳細が閉じないように）
 */
export function useListParams(): [
  URLSearchParams,
  (next: URLSearchParams | ((prev: URLSearchParams) => URLSearchParams), options?: NavigateOptions) => void,
] {
  const listLocation = useContext(ListLocationContext)
  const location = useLocation()
  const { pathname, search } = listLocation ?? location
  const params = useMemo(() => new URLSearchParams(search), [search])
  const showList = useShowList()
  const setParams = useCallback(
    (next: URLSearchParams | ((prev: URLSearchParams) => URLSearchParams), options?: NavigateOptions) => {
      const query = (typeof next === 'function' ? next(new URLSearchParams(params)) : next).toString()
      showList(query ? `${pathname}?${query}` : pathname, options)
    },
    [params, pathname, showList],
  )
  return [params, setParams]
}

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query)
      list.addEventListener('change', onChange)
      return () => list.removeEventListener('change', onChange)
    },
    () => window.matchMedia(query).matches,
    () => false,
  )
}
