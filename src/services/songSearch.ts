/**
 * 曲検索。サービスを差し替え・追加できるよう SongSearchProvider で抽象化する。
 * 現在の実装：Apple iTunes Search API（キー不要・日本のストアで検索）。
 *
 * Apple の条件に従い、ジャケット画像は URL を表示に使うだけで端末には保存しない。
 */
import * as z from 'zod/mini'
import type { MusicInput } from '../db/repo'

export interface SongCandidate {
  trackId: number
  /** iTunes のアーティスト ID（英語表記と日本語表記が同じアーティストかの確認に使う） */
  artistId?: number | null
  title: string
  artist: string
  album: string
  artworkUrl: string | null
  trackViewUrl: string | null
  releaseDate: string | null
}

export type SearchErrorKind = 'offline' | 'rateLimited' | 'failed'

export class SongSearchError extends Error {
  readonly kind: SearchErrorKind
  constructor(kind: SearchErrorKind, message: string) {
    super(message)
    this.kind = kind
  }
}

export interface SongSearchProvider {
  readonly name: string
  search(term: string, signal?: AbortSignal): Promise<SongCandidate[]>
}

const ENDPOINT = 'https://itunes.apple.com/search'
/** Apple の目安（約20回/分）を超えないための最小間隔 */
const MIN_INTERVAL_MS = 3000

const trackSchema = z.object({
  kind: z.optional(z.string()),
  trackId: z.int(),
  artistId: z.optional(z.int()),
  trackName: z.string(),
  artistName: z.string(),
  collectionName: z.optional(z.string()),
  artworkUrl100: z.optional(z.string()),
  trackViewUrl: z.optional(z.string()),
  releaseDate: z.optional(z.string()),
})
const responseSchema = z.object({ results: z.array(z.unknown()) })

/** 想定したドメインの https URL だけを受け入れる */
export function safeUrl(value: string | undefined | null, allowedHost: (host: string) => boolean): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && allowedHost(url.hostname) ? url.toString() : null
  } catch {
    return null
  }
}

export const isArtworkHost = (h: string) => h.endsWith('.mzstatic.com')
export const isAppleMusicHost = (h: string) => h === 'music.apple.com' || h === 'itunes.apple.com'

/** ジャケット画像 URL のサイズを変える（例：100x100bb → 300x300bb） */
export function artworkAt(url: string | null, size: number): string | null {
  if (!url) return null
  return url.replace(/\/\d+x\d+bb\.(jpg|jpeg|png|webp)$/i, `/${size}x${size}bb.jpg`)
}

let lastRequestAt = 0

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (ms <= 0) return resolve()
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(new DOMException('aborted', 'AbortError'))
    })
  })
}

export function parseItunesResponse(json: unknown): SongCandidate[] {
  const parsed = responseSchema.safeParse(json)
  if (!parsed.success) throw new SongSearchError('failed', '検索結果を読み取れませんでした')
  const seen = new Set<number>()
  const result: SongCandidate[] = []
  for (const raw of parsed.data.results) {
    const t = trackSchema.safeParse(raw)
    if (!t.success || (t.data.kind && t.data.kind !== 'song') || seen.has(t.data.trackId)) continue
    seen.add(t.data.trackId)
    result.push({
      trackId: t.data.trackId,
      artistId: t.data.artistId ?? null,
      title: t.data.trackName.slice(0, 300),
      artist: t.data.artistName.slice(0, 300),
      album: (t.data.collectionName ?? '').slice(0, 300),
      artworkUrl: safeUrl(t.data.artworkUrl100, isArtworkHost),
      trackViewUrl: safeUrl(t.data.trackViewUrl, isAppleMusicHost),
      releaseDate: t.data.releaseDate ?? null,
    })
  }
  return result
}

/**
 * 検索 URL を作る。
 * 注意：`media=music` を付けると、iPhone のブラウザからの要求は結果の代わりに
 * ミュージックアプリ用の `musics://` へ転送され（301）、ブラウザでは検索できなくなる。
 * `entity=song` だけで曲に絞り込めるので、`media` は指定しない。
 */
function songSearchParams(term: string): Record<string, string> {
  return { term: term.trim(), country: 'JP', entity: 'song', limit: '25', lang: 'ja_jp' }
}

export function buildSearchUrl(term: string): string {
  return `${ENDPOINT}?${new URLSearchParams(songSearchParams(term))}`
}

/** Apple の回数制限に合わせて間隔を空け、エラーを日本語の説明に直して JSON を返す */
async function requestItunes(params: Record<string, string>, signal?: AbortSignal): Promise<unknown> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new SongSearchError('offline', 'オフラインのため検索できません。手入力で登録できます')
  }
  await wait(lastRequestAt + MIN_INTERVAL_MS - Date.now(), signal)
  lastRequestAt = Date.now()
  let res: Response
  try {
    res = await fetch(`${ENDPOINT}?${new URLSearchParams(params)}`, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' })
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    throw new SongSearchError('failed', '曲検索サービスに接続できませんでした。時間をおいて試すか、手入力で登録してください')
  }
  if (res.status === 403 || res.status === 429) {
    lastRequestAt = Date.now() + 30_000
    throw new SongSearchError('rateLimited', '検索が混み合っています。30秒ほど待ってからもう一度お試しください')
  }
  if (!res.ok) throw new SongSearchError('failed', `曲検索に失敗しました（${res.status}）。手入力でも登録できます`)
  try {
    return await res.json()
  } catch {
    throw new SongSearchError('failed', '検索結果を読み取れませんでした')
  }
}

export const itunesProvider: SongSearchProvider = {
  name: 'Apple iTunes Search API',
  async search(term, signal) {
    const q = term.trim()
    if (!q) return []
    return parseItunesResponse(await requestItunes(songSearchParams(q), signal))
  },
}

export interface ArtistHit {
  artistId: number
  name: string
}

const artistSchema = z.object({ artistId: z.int(), artistName: z.string() })

export function parseArtistResponse(json: unknown): ArtistHit[] {
  const parsed = responseSchema.safeParse(json)
  if (!parsed.success) throw new SongSearchError('failed', '検索結果を読み取れませんでした')
  const seen = new Set<number>()
  const result: ArtistHit[] = []
  for (const raw of parsed.data.results) {
    const a = artistSchema.safeParse(raw)
    if (!a.success || seen.has(a.data.artistId)) continue
    seen.add(a.data.artistId)
    result.push({ artistId: a.data.artistId, name: a.data.artistName.slice(0, 300) })
  }
  return result
}

/**
 * アーティストを名前で検索する。iTunes は英語・ローマ字の別名でも見つける
 * （例：「Kenshi Yonezu」→ 米津玄師 と同じアーティスト ID）。
 */
export async function searchItunesArtists(term: string, signal?: AbortSignal): Promise<ArtistHit[]> {
  const q = term.trim()
  if (!q) return []
  return parseArtistResponse(
    await requestItunes({ term: q, country: 'JP', entity: 'musicArtist', limit: '10', lang: 'ja_jp' }, signal),
  )
}

/**
 * 曲名の欄だけを対象に検索する（最大200件）。iTunes は曲名の英語・ローマ字の別名でも見つける
 * （例：「Hakujitsu」→ 白日）。アーティスト ID で絞り込んで、ローマ字の曲名を確かめるのに使う。
 */
export async function searchItunesSongTitles(term: string, signal?: AbortSignal): Promise<SongCandidate[]> {
  const q = term.trim()
  if (!q) return []
  return parseItunesResponse(
    await requestItunes({ term: q, country: 'JP', entity: 'song', attribute: 'songTerm', limit: '200', lang: 'ja_jp' }, signal),
  )
}

export function candidateToMusicInput(c: SongCandidate): MusicInput {
  return {
    title: c.title,
    artist: c.artist,
    album: c.album,
    source: 'itunes',
    itunesTrackId: c.trackId,
    artworkUrl: c.artworkUrl,
    trackViewUrl: c.trackViewUrl,
    releaseDate: c.releaseDate,
  }
}
