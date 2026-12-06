/**
 * 曲の一斉登録のための解析と照合（UI に依存しない）。
 * - 曲名の一覧（テキスト）を「曲名 / アーティスト」に分解する
 * - YouTube の動画タイトルとチャンネル名から、曲名とアーティストを推定する
 * - iTunes の検索結果から、最も近い候補を選ぶ
 */
import { isRoughReleaseDate, releaseDay } from './releaseDate'
import { normalizeText } from './search'

export interface ImportEntry {
  /** 一覧の中での識別子 */
  key: string
  title: string
  artist: string
  /** 元の行・動画タイトル（確認用） */
  source: string
}

export type LineOrder = 'title-artist' | 'artist-title'

/** 動画タイトルなどに付く「(Official Video)」「【MV】」などの飾りを取り除く */
const NOISE_IN_BRACKETS =
  /[\s　]*[([（【〔［][^)\]）】〕］]*?(official|music\s*video|video|mv|m\/v|audio|lyric|lyrics|visualizer|full|ver\.?|version|live|remaster|公式|歌詞|フル|映像|ライブ|ミュージックビデオ)[^)\]）】〕］]*[)\]）】〕］]/gi
const NOISE_TRAILING = /[\s　]+(official\s*)?(music\s*video|mv|m\/v|lyric\s*video|audio|visualizer)$/i

export function cleanTitle(s: string): string {
  return s.replace(NOISE_IN_BRACKETS, '').replace(NOISE_TRAILING, '').replace(/\s+/g, ' ').trim()
}

/** チャンネル名からアーティスト名を推定する（「- Topic」「Official」などを除く） */
export function cleanChannel(s: string): string {
  return s
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s*(official\s*(youtube\s*)?channel|official|vevo|channel|オフィシャル(チャンネル)?|公式(チャンネル)?)$/i, '')
    .trim()
}

const SEPARATORS = ['\t', ' / ', '／', ' - ', ' – ', ' — ', '｜', ' | ', ' : ']

function split(line: string): [string, string] | null {
  for (const sep of SEPARATORS) {
    const i = line.indexOf(sep)
    if (i > 0) return [line.slice(0, i).trim(), line.slice(i + sep.length).trim()]
  }
  return null
}

/** 曲名の一覧を解析する（1行1曲。番号や再生時間は無視） */
export function parseSongList(text: string, order: LineOrder = 'title-artist'): ImportEntry[] {
  const entries: ImportEntry[] = []
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw
      .replace(/^\s*(\d{1,4}[.)．、:]\s*|[・●•]\s*|[-*]\s+)/, '') // 先頭の番号・記号
      .replace(/\s+\d{1,2}:\d{2}(:\d{2})?\s*$/, '') // 末尾の再生時間
      .trim()
    if (!line) return
    const parts = split(line)
    let title = line
    let artist = ''
    if (parts) {
      ;[title, artist] = order === 'title-artist' ? parts : [parts[1], parts[0]]
    }
    title = cleanTitle(title)
    if (!title) return
    entries.push({ key: `t${i}`, title, artist: artist.trim(), source: raw.trim() })
  })
  return dedupeEntries(entries)
}

/** YouTube のタイトルの区切り（「／」「｜」「：」は空白がなくても区切りとみなす） */
const YT_SEP = /\t|\s+[/|:\-–—]\s+|[\s　]*[／｜：][\s　]*/
/** 「曲名 / アーティスト」の順が多い区切り（それ以外は「アーティスト - 曲名」の順が多い） */
const TITLE_FIRST_SEP = /[/|／｜]/

function firstSegment(s: string): string {
  return s.split(YT_SEP)[0].trim()
}

/** チャンネル名とどのくらい一致するか（1：一致、0.8：一方が他方を含む、0：一致しない） */
function channelMatch(part: string, channel: string): number {
  return similarity(matchKey(part), matchKey(channel))
}

/** YouTube の動画タイトルとチャンネル名から、曲名とアーティストを推定する */
export function parseYouTubeVideo(videoTitle: string, channel: string): { title: string; artist: string } | null {
  const t = videoTitle.trim()
  if (!t || /^(deleted video|private video|削除された動画|非公開動画)$/i.test(t)) return null
  const ch = cleanChannel(channel)
  // YouTube Music の自動生成チャンネル（「アーティスト - Topic」）は、タイトルがそのまま曲名
  if (/\s-\sTopic$/i.test(channel)) return { title: cleanTitle(t), artist: ch }
  // 「【MV】」「(Official Video)」などの飾りを先に除く
  const s = cleanTitle(t)
  // 「アーティスト『曲名』」「アーティスト「曲名」」
  const quoted = /^(.*?)[\s　]*[『「](.+?)[』」]/.exec(s)
  if (quoted && quoted[2].trim()) {
    return { title: cleanTitle(quoted[2]), artist: cleanTitle(quoted[1]) || ch }
  }
  // 「【アーティスト】曲名」（括弧の中がチャンネル名と同じとき）
  const lead = /^[【［[]([^】］\]]+)[】］\]][\s　]*(.+)$/.exec(s)
  if (lead && ch && channelMatch(lead[1], ch) > 0) return { title: cleanTitle(lead[2]), artist: lead[1].trim() }
  // 区切りがあるとき：チャンネル名と一致する側をアーティストとし、わからなければ区切りの種類で決める。
  // 3つ目以降（「/ THE FIRST TAKE」など）は使わない
  const m = YT_SEP.exec(s)
  if (m && m.index > 0) {
    const left = s.slice(0, m.index).trim()
    const right = firstSegment(s.slice(m.index + m[0].length))
    if (right) {
      const l = ch ? channelMatch(left, ch) : 0
      const r = ch ? channelMatch(right, ch) : 0
      const titleFirst = r > l || (r === l && TITLE_FIRST_SEP.test(m[0]))
      return titleFirst ? { title: cleanTitle(left), artist: right } : { title: cleanTitle(right), artist: left }
    }
  }
  return { title: s || cleanTitle(t), artist: ch }
}

/** 照合用の正規化（表記の揺れ・空白・記号・飾りを取り除く） */
export function matchKey(s: string): string {
  return normalizeText(cleanTitle(s))
    .replace(/[\s'"’`.,!！?？~〜・･\-－–—_/／&＆]/g, '')
    .replace(/\(.*?\)|（.*?）/g, '')
}

export function entryKey(title: string, artist: string): string {
  return `${matchKey(title)}|${matchKey(artist)}`
}

/** 同じ曲（曲名・アーティストが同じ）を1つにまとめる */
export function dedupeEntries(entries: ImportEntry[]): ImportEntry[] {
  const seen = new Set<string>()
  return entries.filter((e) => {
    const k = entryKey(e.title, e.artist)
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

function similarity(a: string, b: string): number {
  if (!a || !b) return 0
  if (a === b) return 1
  if (Math.min(a.length, b.length) >= 2 && (a.includes(b) || b.includes(a))) return 0.8
  return 0
}

export interface CandidateLike {
  trackId?: number
  artistId?: number | null
  title: string
  artist: string
  releaseDate?: string | null
}

/** 照合の手がかり（iTunes 側で確かめられたこと） */
export interface MatchHints {
  /** 元のアーティスト名と同じアーティストだと確かめられた iTunes のアーティスト ID */
  artistIds?: ReadonlySet<number>
  /** 元の曲名（英語・ローマ字）で曲名を検索して見つかった曲の ID */
  titleTrackIds?: ReadonlySet<number>
}

const JAPANESE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff66-\uff9f]/

/** 英字を含むか（英語・ローマ字表記の可能性がある） */
export function hasLatin(s: string): boolean {
  return /[a-z]/i.test(s)
}

/** 英語・ローマ字だけで書かれているか（かな・漢字を含まない） */
export function isLatinOnly(s: string): boolean {
  return hasLatin(s) && !JAPANESE.test(s)
}

function tokens(s: string): string {
  return normalizeText(s)
    .split(/[\s,、&＆/／・･]+/)
    .filter(Boolean)
    .sort()
    .join(' ')
}

/** アーティスト名が同じか（大文字小文字・語順の違い「Hitoto Yo」「Yo Hitoto」も同じとみなす） */
export function sameArtistName(a: string, b: string): boolean {
  if (!a.trim() || !b.trim()) return false
  return tokens(a) === tokens(b) || similarity(matchKey(a), matchKey(b)) >= 0.8
}

/** 飾りを除いた曲名（「怪獣の花唄 - replica -」→「怪獣の花唄」、「白日 (Live …)」→「白日」） */
export function baseTitle(s: string): string {
  const base = s
    .replace(/[\s　]*[([（【〔［][^)\]）】〕］]*[)\]）】〕］]/g, '')
    .replace(/\s+[-–—]\s.*$/, '')
    .trim()
  return base || s.trim()
}

/** 曲名が文字の上で一致するか（括弧の飾りや表記の揺れは無視） */
export function sameTitle(a: string, b: string): boolean {
  return similarity(matchKey(a), matchKey(b)) > 0
}

export type MatchQuality = 'good' | 'uncertain' | 'none'

/** ライブ・カラオケ・オルゴール・カバーなど、元の曲とは別の版を示す語 */
const VARIANT =
  /(live|ライブ|karaoke|カラオケ|instrumental|inst\b|インスト|off\s*vocal|オフボーカル|オルゴール|music\s*box|piano|ピアノ|acoustic|アコースティック|(re-?)?mix|リミックス|the\s*first\s*take|sped\s*up|slowed|cover|カバー|弾き語り|歌ってみた|tv\s*(size|ver)|ver\.|version|バージョン|remaster|demo|デモ|原曲|オリジナルアーティスト|orchestra|オーケストラ|healing|lo-?fi|a\s*cappella|アカペラ|8\s*bit)/i

/** 曲名のうち飾りの部分（括弧の中と「 - 」の後ろ） */
function decoration(title: string): string {
  const inBrackets = title.match(/[([（【〔［][^)\]）】〕］]*[)\]）】〕］]/g) ?? []
  const after = /\s[-–—]\s(.+)$/.exec(title)?.[1] ?? ''
  return [...inBrackets, after].join(' ')
}

/** 候補が別の版か（元の曲名・動画タイトルにその語があれば、別の版とはみなさない） */
export function isVariant(candidateTitle: string, original: string): boolean {
  return VARIANT.test(decoration(candidateTitle)) && !VARIANT.test(original)
}

/**
 * リリース日の早さの順位（小さいほど早い）。日本時間の暦日で比べ、同じ日なら同順位。
 * iTunes には「1996-01-01」のように年しかわからない仮の日付があるため、同じ年の中では後回しにする。
 * 日付がなければ最後。
 */
function releaseRank(d: string | null | undefined): [number, number, number] {
  const day = releaseDay(d)
  if (!day) return [Number.POSITIVE_INFINITY, 1, 0]
  return [day.y, isRoughReleaseDate(d) ? 1 : 0, day.m * 100 + day.d]
}

function releasedEarlier(a: string | null | undefined, b: string | null | undefined): boolean {
  const ra = releaseRank(a)
  const rb = releaseRank(b)
  for (let i = 0; i < 3; i++) if (ra[i] !== rb[i]) return ra[i] < rb[i]
  return false
}

/**
 * 検索結果から最も近い候補を選ぶ。曲名が一致しない候補は選ばない。
 * - 別の版（ライブ・カラオケなど）は、元の曲名にその語がない限り優先度を下げる
 * - 括弧も含めて曲名が完全に一致する候補を少し優先する（「(feat. …)」などの版より元の曲）
 * - 同じ点数なら、最も早くリリースされたもの（リリース日を思い出の日付に使えるように）。同じ日なら検索順
 * - 曲名とアーティストが逆に読み取られていても、両方が一致すれば見つける（swapped）
 * - 英語・ローマ字表記（「Aimyon」「Marigold」）は文字では比べられないため、iTunes 側で
 *   確かめられた手がかり（hints）があれば一致とみなす
 */
export function pickBest<C extends CandidateLike>(
  entry: { title: string; artist: string; source?: string },
  candidates: C[],
  hints: MatchHints = {},
): { best: C | null; quality: MatchQuality; swapped: boolean } {
  let best: C | null = null
  let bestScore = 0
  let bestArtist = 0
  let swapped = false
  const original = `${entry.title} ${entry.source ?? ''}`
  const orientations = entry.artist ? [false, true] : [false]
  for (const c of candidates) {
    for (const sw of orientations) {
      const title = sw ? entry.artist : entry.title
      const artist = sw ? entry.title : entry.artist
      let t = similarity(matchKey(title), matchKey(c.title))
      if (t === 0 && !sw && c.trackId !== undefined && hints.titleTrackIds?.has(c.trackId)) t = 1
      if (t === 0) continue
      let a = artist ? similarity(matchKey(artist), matchKey(c.artist)) : 0.5
      if (!sw && c.artistId != null && hints.artistIds?.has(c.artistId)) a = 1
      if (sw && a < 0.8) continue
      const exact = normalizeText(title) === normalizeText(c.title) ? 0.2 : 0
      const score = t * 2 + a + exact - (isVariant(c.title, original) ? 1.5 : 0) - (sw ? 0.1 : 0)
      const tie = best !== null && Math.abs(score - bestScore) < 1e-9
      if ((!tie && score > bestScore) || (tie && releasedEarlier(c.releaseDate, best!.releaseDate))) {
        best = c
        bestScore = score
        bestArtist = a
        swapped = sw
      }
    }
  }
  if (!best) return { best: null, quality: 'none', swapped: false }
  return { best, quality: bestArtist >= 0.8 && bestScore >= 2.4 ? 'good' : 'uncertain', swapped }
}
