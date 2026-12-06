/**
 * 曲のリリース日を、日付入力に入れられる形にする。
 * iTunes は UTC の日時（例 2013-06-26T12:00:00Z）で返すので、日本時間の日付に直す。
 * 手入力の「YYYY-MM-DD」はそのままの日付として扱う。
 */
import type { DatePoint } from './fuzzyDate'

export interface ReleaseDay {
  y: number
  m: number
  d: number
}

/** 保存されているリリース日を暦日にする（日本時間） */
export function releaseDay(value: string | null | undefined): ReleaseDay | null {
  if (!value) return null
  const plain = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (plain) return { y: Number(plain[1]), m: Number(plain[2]), d: Number(plain[3]) }
  const t = Date.parse(value)
  if (Number.isNaN(t)) return null
  // 日本時間（UTC+9、夏時間なし）の暦日
  const jst = new Date(t + 9 * 3600_000)
  return { y: jst.getUTCFullYear(), m: jst.getUTCMonth() + 1, d: jst.getUTCDate() }
}

/**
 * iTunes の「1月1日」は、年しかわからない曲に付く仮の日付であることが多い
 * （例：CYCLE HIT のチェリーは 1996-01-01、First Love は 1999-01-01）。
 * 自分で入力した「YYYY-MM-DD」は仮の日付とはみなさない。
 */
export function isRoughReleaseDate(value: string | null | undefined): boolean {
  if (!value || /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return false
  const day = releaseDay(value)
  return !!day && day.m === 1 && day.d === 1
}

/** 日付入力に入れる値。仮の日付（iTunes の1月1日）は年の精度にして、正確そうに見せない */
export function releaseDatePoint(value: string | null | undefined): Extract<DatePoint, { p: 'day' } | { p: 'year' }> | null {
  const day = releaseDay(value)
  if (!day) return null
  if (isRoughReleaseDate(value)) return { p: 'year', y: day.y }
  return { p: 'day', ...day }
}
