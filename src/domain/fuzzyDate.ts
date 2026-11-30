/**
 * 曖昧な日付（FuzzyDate）の表現と計算。
 *
 * - 精度（日・月・季節・年）をデータとして保持し、不明な月日を勝手に補わない。
 * - 計算はすべて「1970-01-01 からの日数」（UTC基準の暦日。タイムゾーンの影響なし）で行う。
 * - 冬は 12月〜翌2月。季節指定の y は「冬が始まる年」（2024 → 2024年12月〜2025年2月）。
 */

export type Season = 'spring' | 'summer' | 'autumn' | 'winter'

export const SEASONS: readonly Season[] = ['spring', 'summer', 'autumn', 'winter']

export const SEASON_LABEL: Record<Season, string> = {
  spring: '春',
  summer: '夏',
  autumn: '秋',
  winter: '冬',
}

export type DatePoint =
  | { p: 'day'; y: number; m: number; d: number; approx?: boolean }
  | { p: 'month'; y: number; m: number; approx?: boolean }
  | { p: 'season'; y: number; s: Season; approx?: boolean }
  | { p: 'year'; y: number; approx?: boolean }

export type Precision = DatePoint['p']

export interface FuzzyDate {
  start: DatePoint
  /** あれば期間。端点ごとに精度が異なってよい。 */
  end?: DatePoint
}

/** [lo, hi) の半開区間（日数） */
export type Interval = readonly [number, number]

export const MIN_YEAR = 1800
export const MAX_YEAR = 2200

const MS_PER_DAY = 86_400_000

/** 暦日 → 日数（整数）。0〜99年が1900年代に解釈される Date.UTC の癖を避ける。 */
export function dayNumber(y: number, m: number, d: number): number {
  const date = new Date(0)
  date.setUTCFullYear(y, m - 1, d)
  date.setUTCHours(0, 0, 0, 0)
  return Math.round(date.getTime() / MS_PER_DAY)
}

/** 日数 → 暦日 */
export function fromDayNumber(n: number): { y: number; m: number; d: number } {
  const date = new Date(Math.floor(n) * MS_PER_DAY)
  return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() }
}

export function daysInMonth(y: number, m: number): number {
  return dayNumber(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 1) - dayNumber(y, m, 1)
}

/** 季節の開始月（冬は12月） */
const SEASON_START_MONTH: Record<Season, number> = { spring: 3, summer: 6, autumn: 9, winter: 12 }

export function seasonOfMonth(m: number): Season {
  if (m >= 3 && m <= 5) return 'spring'
  if (m >= 6 && m <= 8) return 'summer'
  if (m >= 9 && m <= 11) return 'autumn'
  return 'winter'
}

/** ある月が属する季節の「季節年」（1・2月は前年の冬） */
export function seasonYearOfMonth(y: number, m: number): number {
  return m <= 2 ? y - 1 : y
}

export function seasonInterval(y: number, s: Season): Interval {
  const sm = SEASON_START_MONTH[s]
  const lo = dayNumber(y, sm, 1)
  const hi = s === 'winter' ? dayNumber(y + 1, 3, 1) : dayNumber(y, sm + 3, 1)
  return [lo, hi]
}

export function pointInterval(p: DatePoint): Interval {
  switch (p.p) {
    case 'day': {
      const lo = dayNumber(p.y, p.m, p.d)
      return [lo, lo + 1]
    }
    case 'month':
      return [dayNumber(p.y, p.m, 1), dayNumber(p.m === 12 ? p.y + 1 : p.y, p.m === 12 ? 1 : p.m + 1, 1)]
    case 'season':
      return seasonInterval(p.y, p.s)
    case 'year':
      return [dayNumber(p.y, 1, 1), dayNumber(p.y + 1, 1, 1)]
  }
}

/** 日付が示す区間（検索・絞り込み・既定配置の基準） */
export function dateInterval(fd: FuzzyDate): Interval {
  const [lo] = pointInterval(fd.start)
  const [, hi] = pointInterval(fd.end ?? fd.start)
  return [lo, hi]
}

/** 「頃」が付いた端点で、並び替え時に動かせる範囲を広げる量（日） */
const APPROX_MARGIN: Record<Precision, number> = { day: 7, month: 31, season: 31, year: 183 }

/** 並び替えで動かせる範囲（「頃」の端点だけ少し広い） */
export function allowedInterval(fd: FuzzyDate): Interval {
  const [lo, hi] = dateInterval(fd)
  const endPoint = fd.end ?? fd.start
  const loMargin = fd.start.approx ? APPROX_MARGIN[fd.start.p] : 0
  const hiMargin = endPoint.approx ? APPROX_MARGIN[endPoint.p] : 0
  return [lo - loMargin, hi + hiMargin]
}

/** 冬の帯の位置：翌年1月1日の直前（2進数で正確に表せる小さな値だけ前） */
export const BAND_EPSILON = 1 / 1024

export function bandKey(winterStartYear: number): number {
  return dayNumber(winterStartYear + 1, 1, 1) - BAND_EPSILON
}

/** 区間の終わりを含まない「年の境目」 */
export function yearStartKey(y: number): number {
  return dayNumber(y, 1, 1)
}

/** 単独の冬指定（期間ではない）か */
export function isSingleWinter(fd: FuzzyDate): boolean {
  return !fd.end && fd.start.p === 'season' && fd.start.s === 'winter'
}

/** 自動配置の位置：区間の中央。単独の冬は年の境目の帯。 */
export function autoKey(fd: FuzzyDate): number {
  if (isSingleWinter(fd)) return bandKey(fd.start.y)
  const [lo, hi] = dateInterval(fd)
  return (lo + hi) / 2
}

/** 位置（日数）が属する暦年 */
export function yearOfKey(key: number): number {
  return fromDayNumber(key).y
}

/** その位置が冬の帯なら冬の開始年を返す */
export function bandYearOfKey(key: number): number | null {
  const y = yearOfKey(key + 1) - 1
  return key === bandKey(y) ? y : null
}

// ───────────────────────── 検証 ─────────────────────────

export function validatePoint(p: DatePoint): string | null {
  if (!Number.isInteger(p.y) || p.y < MIN_YEAR || p.y > MAX_YEAR) {
    return `年は${MIN_YEAR}〜${MAX_YEAR}の範囲で入力してください`
  }
  if (p.p === 'month' || p.p === 'day') {
    if (!Number.isInteger(p.m) || p.m < 1 || p.m > 12) return '月を選んでください'
  }
  if (p.p === 'day') {
    if (!Number.isInteger(p.d) || p.d < 1 || p.d > daysInMonth(p.y, p.m)) return '日付が正しくありません'
  }
  if (p.p === 'season' && !SEASONS.includes(p.s)) return '季節を選んでください'
  return null
}

export function validateFuzzyDate(fd: FuzzyDate): string | null {
  const startError = validatePoint(fd.start)
  if (startError) return startError
  if (!fd.end) return null
  const endError = validatePoint(fd.end)
  if (endError) return `終了：${endError}`
  const [sLo, sHi] = pointInterval(fd.start)
  const [eLo, eHi] = pointInterval(fd.end)
  if (eLo < sLo || eHi < sHi) return '終了は開始より後にしてください'
  if (eLo === sLo && eHi === sHi) return '開始と終了が同じです。期間にしない場合は「期間」をオフにしてください'
  return null
}

export function pointsEqual(a: DatePoint, b: DatePoint): boolean {
  return JSON.stringify(normalizePoint(a)) === JSON.stringify(normalizePoint(b))
}

/** 保存用に不要なキーを落とした正規形にする */
export function normalizePoint(p: DatePoint): DatePoint {
  const approx = p.approx ? { approx: true } : {}
  switch (p.p) {
    case 'day':
      return { p: 'day', y: p.y, m: p.m, d: p.d, ...approx }
    case 'month':
      return { p: 'month', y: p.y, m: p.m, ...approx }
    case 'season':
      return { p: 'season', y: p.y, s: p.s, ...approx }
    case 'year':
      return { p: 'year', y: p.y, ...approx }
  }
}

export function normalizeFuzzyDate(fd: FuzzyDate): FuzzyDate {
  return fd.end ? { start: normalizePoint(fd.start), end: normalizePoint(fd.end) } : { start: normalizePoint(fd.start) }
}

// ───────────────────────── 表示 ─────────────────────────

function seasonText(y: number, s: Season, withYear: boolean): string {
  if (s === 'winter') {
    const next = String((y + 1) % 100).padStart(2, '0')
    return withYear ? `${y}〜${next}年 冬` : '冬'
  }
  return withYear ? `${y}年 ${SEASON_LABEL[s]}` : SEASON_LABEL[s]
}

/** 端点を文字列にする。prev があれば、同じ年・月の部分を省略する。 */
function pointText(p: DatePoint, opts: { omitYear?: boolean; prev?: DatePoint }): string {
  const ap = p.approx ? '頃' : ''
  const prev = opts.prev
  const sameYear = prev !== undefined && prev.y === p.y && prev.p !== 'season' && p.p !== 'season'
  const omitYear = opts.omitYear || sameYear
  switch (p.p) {
    case 'day': {
      const sameMonth = sameYear && prev !== undefined && (prev.p === 'day' || prev.p === 'month') && prev.m === p.m
      if (sameMonth) return `${p.d}日${ap}`
      return `${omitYear ? '' : `${p.y}年`}${p.m}月${p.d}日${ap}`
    }
    case 'month':
      return `${omitYear ? '' : `${p.y}年`}${p.m}月${ap}`
    case 'season':
      return `${seasonText(p.y, p.s, !opts.omitYear || p.s === 'winter')}${ap}`
    case 'year':
      return `${p.y}年${ap}`
  }
}

/**
 * 日付を日本語で表示する。
 * @param contextYear タイムラインの年見出しの中など、年が自明なときに省略する年
 */
export function formatFuzzyDate(fd: FuzzyDate, contextYear?: number): string {
  const omitStartYear = contextYear !== undefined && fd.start.y === contextYear && fd.start.p !== 'year'
  const start = pointText(fd.start, { omitYear: omitStartYear })
  if (!fd.end) return start
  const end = pointText(fd.end, { prev: fd.start })
  return `${start}〜${end}`
}

/** 精度の説明（入力画面のプレビュー用） */
export function describeInterval(fd: FuzzyDate): string {
  const [lo, hi] = dateInterval(fd)
  const a = fromDayNumber(lo)
  const b = fromDayNumber(hi - 1)
  const days = hi - lo
  if (days === 1) return `${a.y}年${a.m}月${a.d}日`
  return `${a.y}年${a.m}月${a.d}日〜${b.y}年${b.m}月${b.d}日（${days}日間）`
}

/** 位置（日数）を短い日付文字列に */
export function formatKey(key: number): string {
  const { y, m, d } = fromDayNumber(key)
  return `${y}年${m}月${d}日`
}

/** 区間の長さ（日） */
export function intervalLength([lo, hi]: Interval): number {
  return hi - lo
}

export function intervalsOverlap(a: Interval, b: Interval): boolean {
  return a[0] < b[1] && b[0] < a[1]
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

/** 今日の日付（端末のローカル時刻基準） */
export function todayPoint(now = new Date()): { y: number; m: number; d: number } {
  return { y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() }
}

/** 季節テーマ用：その月の季節 */
export function seasonOfDate(now = new Date()): Season {
  return seasonOfMonth(now.getMonth() + 1)
}

/** その区間に関わる季節（区間が半年以内のときのみ。年だけ等の記録は季節不明） */
export function seasonsOfInterval(iv: Interval): Season[] {
  if (intervalLength(iv) > 183) return []
  const result = new Set<Season>()
  const [lo, hi] = iv
  let cursor = lo
  while (cursor < hi) {
    const { y, m } = fromDayNumber(cursor)
    result.add(seasonOfMonth(m))
    cursor = dayNumber(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 1)
  }
  return SEASONS.filter((s) => result.has(s))
}

/** 区間が触れる暦年の一覧 */
export function yearsOfInterval([lo, hi]: Interval): number[] {
  const first = fromDayNumber(lo).y
  const last = fromDayNumber(hi - 1).y
  const years: number[] = []
  for (let y = first; y <= last; y++) years.push(y)
  return years
}
