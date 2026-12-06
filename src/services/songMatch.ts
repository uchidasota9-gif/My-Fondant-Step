/**
 * 一斉登録の1曲分の照合（iTunes への問い合わせの組み立て）。
 *
 * 1. 「曲名 アーティスト」で検索し、文字の上で比べる（多くの曲はここで決まる）
 * 2. 決まらず、アーティスト名が英語・ローマ字（例：Aimyon、Kenshi Yonezu）なら、
 *    iTunes のアーティスト検索で同じアーティストの ID を調べる（アーティストごとに1回だけ）
 * 3. それでも曲名が合わず、曲名が英語・ローマ字（例：Marigold、Hakujitsu）なら、
 *    曲名の欄だけを対象に検索し、そのアーティストの曲が見つかれば一致とみなす
 * 4. 3 で見つかったのが別の版（「- replica -」など）なら、日本語の曲名で検索し直して元の曲を探す
 *
 * 2〜4 は文字で決まらなかったときだけ行う（Apple の回数制限があり、1回ごとに約3秒かかるため）。
 */
import { normalizeText } from '../domain/search'
import { baseTitle, hasLatin, isLatinOnly, matchKey, pickBest, sameArtistName, sameTitle, type MatchQuality } from '../domain/songImport'
import type { ArtistHit, SongCandidate } from './songSearch'

export interface MatchDeps {
  searchSongs(term: string, signal?: AbortSignal): Promise<SongCandidate[]>
  searchArtists(term: string, signal?: AbortSignal): Promise<ArtistHit[]>
  searchSongTitles(term: string, signal?: AbortSignal): Promise<SongCandidate[]>
}

/** 照合のあいだ使い回す、アーティスト名 → アーティスト ID の対応 */
export type ArtistCache = Map<string, number[]>

export interface MatchOutcome {
  best: SongCandidate | null
  quality: MatchQuality
  swapped: boolean
  /** 画面に出す候補（選ばれた候補が先頭） */
  candidates: SongCandidate[]
}

const MAX_CANDIDATES = 5

export async function matchEntry(
  entry: { title: string; artist: string; source?: string },
  deps: MatchDeps,
  cache: ArtistCache,
  signal?: AbortSignal,
): Promise<MatchOutcome> {
  let results = await deps.searchSongs(`${entry.title} ${entry.artist}`.trim(), signal)
  if (!results.length && entry.artist) results = await deps.searchSongs(entry.title, signal)
  let pick = pickBest(entry, results)
  if (pick.quality === 'good') return outcome(pick, results)

  // 2. 同じアーティストの ID（文字で一致した候補から。なければ英語・ローマ字の名前を iTunes で調べる）
  const artistIds = new Set<number>()
  for (const c of results) if (c.artistId != null && sameArtistName(entry.artist, c.artist)) artistIds.add(c.artistId)
  if (!artistIds.size && entry.artist && hasLatin(entry.artist)) {
    const key = matchKey(entry.artist)
    let ids = cache.get(key)
    if (!ids) {
      const hits = await deps.searchArtists(entry.artist, signal)
      ids = hits.filter((h) => sameArtistName(entry.artist, h.name)).map((h) => h.artistId)
      cache.set(key, ids)
    }
    for (const id of ids) artistIds.add(id)
  }

  // 3. 英語・ローマ字の曲名を、曲名の欄だけの検索で確かめる
  const titleTrackIds = new Set<number>()
  let candidates = results
  const titleFound = results.some((c) => c.artistId != null && artistIds.has(c.artistId) && sameTitle(entry.title, c.title))
  if (artistIds.size && !titleFound && isLatinOnly(entry.title)) {
    const byTitle = (await deps.searchSongTitles(entry.title, signal)).filter((c) => c.artistId != null && artistIds.has(c.artistId))
    for (const c of byTitle) titleTrackIds.add(c.trackId)
    const known = new Set(results.map((c) => c.trackId))
    candidates = [...results, ...byTitle.filter((c) => !known.has(c.trackId))]
  }

  pick = pickBest(entry, candidates, { artistIds, titleTrackIds })

  // 4. ローマ字の別名が付いているのが別の版（「怪獣の花唄 - replica -」など）だけのことがある。
  //    飾りを除いた日本語の曲名で検索し直して、元の曲を探す
  const best = pick.best
  if (best && titleTrackIds.has(best.trackId) && normalizeText(baseTitle(best.title)) !== normalizeText(best.title)) {
    const title = baseTitle(best.title)
    const more = await deps.searchSongs(`${title} ${best.artist}`, signal)
    const known = new Set(candidates.map((c) => c.trackId))
    candidates = [...more.filter((c) => !known.has(c.trackId)), ...candidates]
    const retry = pickBest({ title, artist: best.artist, source: entry.source }, candidates, { artistIds })
    if (retry.best && retry.quality === 'good') pick = { ...retry, swapped: false }
  }
  return outcome(pick, candidates)
}

function outcome(pick: ReturnType<typeof pickBest<SongCandidate>>, results: SongCandidate[]): MatchOutcome {
  const { best, quality, swapped } = pick
  const candidates = best ? [best, ...results.filter((r) => r !== best).slice(0, MAX_CANDIDATES - 1)] : results.slice(0, MAX_CANDIDATES)
  return { best, quality, swapped, candidates }
}
