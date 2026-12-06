/**
 * YouTube Data API v3 でプレイリストの曲を読み込む（曲の一斉登録用）。
 *
 * - API キーはユーザーが自分で取得し、端末内にだけ保存する（バックアップには含めない）
 * - 読めるのは「公開」「限定公開」のプレイリストのみ（非公開は API キーでは読めない）
 * - Google の API キーをウェブサイトで制限できるよう、この要求に限って参照元（サイトのオリジン）を送る
 * - 消費量：50曲ごとに 1 ユニット（無料枠は1日 10,000 ユニット）
 */
import * as z from 'zod/mini'

const API = 'https://www.googleapis.com/youtube/v3'
/** 読み込む曲数の上限（API の消費とメモリへの配慮） */
export const MAX_PLAYLIST_ITEMS = 1000

export type YouTubeErrorKind = 'noKey' | 'badUrl' | 'unsupported' | 'notFound' | 'private' | 'keyInvalid' | 'referer' | 'quota' | 'network' | 'failed'

export class YouTubeError extends Error {
  readonly kind: YouTubeErrorKind
  constructor(kind: YouTubeErrorKind, message: string) {
    super(message)
    this.kind = kind
  }
}

export interface PlaylistVideo {
  videoId: string
  title: string
  channel: string
}

/** URL（YouTube / YouTube Music）またはプレイリスト ID から、プレイリスト ID を取り出す */
export function extractPlaylistId(input: string): string {
  const text = input.trim()
  if (!text) throw new YouTubeError('badUrl', 'プレイリストの URL を入力してください')
  let id = ''
  try {
    const url = new URL(text)
    const host = url.hostname.replace(/^www\.|^m\./, '')
    if (!['youtube.com', 'music.youtube.com', 'youtu.be'].includes(host)) {
      throw new YouTubeError('badUrl', 'YouTube または YouTube Music のプレイリストの URL を入力してください')
    }
    id = url.searchParams.get('list') ?? ''
    const browse = /\/browse\/VL([\w-]+)/.exec(url.pathname)
    if (!id && browse) id = browse[1]
  } catch (e) {
    if (e instanceof YouTubeError) throw e
    id = text // URL でなければ ID とみなす
  }
  if (id === 'LM' || id === 'LL' || id === 'WL' || /^RD/.test(id)) {
    throw new YouTubeError('unsupported', '「高く評価した曲」や自動生成のミックスは読み込めません。自分で作ったプレイリストに曲を入れて、そのプレイリストを公開または限定公開にしてください')
  }
  if (!/^[\w-]{10,80}$/.test(id)) {
    throw new YouTubeError('badUrl', 'プレイリストの URL を読み取れませんでした。共有の「リンクをコピー」で取得した URL を貼ってください')
  }
  return id
}

const errorSchema = z.object({
  error: z.object({
    code: z.optional(z.number()),
    message: z.optional(z.string()),
    errors: z.optional(z.array(z.object({ reason: z.optional(z.string()) }))),
  }),
})

async function call(path: string, params: Record<string, string>, signal?: AbortSignal): Promise<unknown> {
  const url = `${API}/${path}?${new URLSearchParams(params)}`
  let res: Response
  try {
    // API キーを「ウェブサイト」で制限した場合に備え、参照元としてサイトのオリジンだけを送る
    res = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'origin' })
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    throw new YouTubeError('network', 'YouTube に接続できませんでした。通信環境を確認してください')
  }
  let json: unknown = null
  try {
    json = await res.json()
  } catch {
    // 下で状態コードから判断する
  }
  if (res.ok) return json
  const parsed = errorSchema.safeParse(json)
  const reason = parsed.success ? (parsed.data.error.errors?.[0]?.reason ?? '') : ''
  const message = parsed.success ? (parsed.data.error.message ?? '') : ''
  if (/keyInvalid|API key not valid/i.test(reason + message)) {
    throw new YouTubeError('keyInvalid', 'API キーが正しくありません。設定した API キーを確認してください')
  }
  if (/referer|referrer/i.test(reason + message)) {
    throw new YouTubeError('referer', 'API キーのウェブサイトの制限で拒否されました。制限にこのサイトの URL が入っているか確認してください')
  }
  if (/quota/i.test(reason)) throw new YouTubeError('quota', '本日の YouTube API の利用上限に達しました。明日もう一度お試しください')
  if (/playlistNotFound/i.test(reason) || res.status === 404) {
    throw new YouTubeError('notFound', 'プレイリストが見つかりません。非公開の場合は「公開」または「限定公開」にしてください')
  }
  if (/playlistItemsNotAccessible|forbidden/i.test(reason) || res.status === 403) {
    throw new YouTubeError('private', 'このプレイリストは読み込めません。「公開」または「限定公開」にしてから、もう一度お試しください')
  }
  throw new YouTubeError('failed', `YouTube からの読み込みに失敗しました（${res.status}）`)
}

const playlistSchema = z.object({
  items: z.optional(z.array(z.object({ snippet: z.optional(z.object({ title: z.optional(z.string()) })) }))),
})

const itemsSchema = z.object({
  nextPageToken: z.optional(z.string()),
  items: z.optional(
    z.array(
      z.object({
        snippet: z.optional(
          z.object({
            title: z.optional(z.string()),
            videoOwnerChannelTitle: z.optional(z.string()),
            resourceId: z.optional(z.object({ videoId: z.optional(z.string()) })),
          }),
        ),
      }),
    ),
  ),
})

export async function fetchPlaylist(
  playlistId: string,
  apiKey: string,
  opts: { signal?: AbortSignal; onProgress?: (loaded: number) => void } = {},
): Promise<{ title: string; videos: PlaylistVideo[] }> {
  const key = apiKey.trim()
  if (!key) throw new YouTubeError('noKey', 'YouTube Data API キーを設定してください')
  const meta = playlistSchema.safeParse(await call('playlists', { part: 'snippet', id: playlistId, key, fields: 'items(snippet(title))' }, opts.signal))
  if (meta.success && meta.data.items?.length === 0) {
    throw new YouTubeError('notFound', 'プレイリストが見つかりません。非公開の場合は「公開」または「限定公開」にしてください')
  }
  const title = (meta.success && meta.data.items?.[0]?.snippet?.title) || 'プレイリスト'
  const videos: PlaylistVideo[] = []
  let pageToken = ''
  do {
    const raw = await call(
      'playlistItems',
      {
        part: 'snippet',
        playlistId,
        maxResults: '50',
        key,
        fields: 'nextPageToken,items(snippet(title,videoOwnerChannelTitle,resourceId(videoId)))',
        ...(pageToken ? { pageToken } : {}),
      },
      opts.signal,
    )
    const page = itemsSchema.safeParse(raw)
    if (!page.success) throw new YouTubeError('failed', 'プレイリストの内容を読み取れませんでした')
    for (const item of page.data.items ?? []) {
      const s = item.snippet
      if (!s?.title) continue
      videos.push({ videoId: s.resourceId?.videoId ?? '', title: s.title.slice(0, 300), channel: (s.videoOwnerChannelTitle ?? '').slice(0, 300) })
    }
    opts.onProgress?.(videos.length)
    pageToken = page.data.nextPageToken ?? ''
  } while (pageToken && videos.length < MAX_PLAYLIST_ITEMS)
  return { title, videos: videos.slice(0, MAX_PLAYLIST_ITEMS) }
}
