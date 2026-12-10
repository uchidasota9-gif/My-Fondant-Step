/**
 * 同期の版（ハイブリッド論理時計）。版は文字列で、文字列として比べた大小がそのまま新旧の順になる。
 *
 *   ふつうの版：<時刻9桁>.<カウンター4桁>.<端末ID12桁>（どれも36進数の小文字と数字）
 *   自動の版：<もとの版>~<端末ID>
 *
 * 自動の版は、取り込んだあとの整え（参照の付け替えなど）で付ける。もとの版より新しく、
 * もとの版を見たあとにどの端末でされた変更よりも古い（ユーザーの変更を上書きしない）。
 * 文字列の比較で「もとの版 < もとの版~X < もとの版より新しいふつうの版」となるため。
 */

export const DEVICE_ID_LENGTH = 12
const T_WIDTH = 9
const C_WIDTH = 4
const C_MAX = 36 ** C_WIDTH - 1
const T_MAX = 36 ** T_WIDTH - 1

const STAMP_RE = /^[0-9a-z]{9}\.[0-9a-z]{4}\.[0-9a-z]{12}(?:~[0-9a-z]{12})*$/
const DEVICE_RE = /^[0-9a-z]{12}$/

/** 時計（最後に作った・見た版の時刻とカウンター） */
export interface Clock {
  t: number
  c: number
}

export const ZERO_CLOCK: Clock = { t: 0, c: 0 }

export function isStamp(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 400 && STAMP_RE.test(value)
}

export function isDeviceId(value: unknown): value is string {
  return typeof value === 'string' && DEVICE_RE.test(value)
}

/** 端末ID（同期を始めるときに1回だけ作る） */
export function newDeviceId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(DEVICE_ID_LENGTH))
  return Array.from(bytes, (b) => (b % 36).toString(36)).join('')
}

export function encodeStamp(clock: Clock, deviceId: string): string {
  const t = Math.min(Math.max(0, Math.floor(clock.t)), T_MAX)
  return `${t.toString(36).padStart(T_WIDTH, '0')}.${clock.c.toString(36).padStart(C_WIDTH, '0')}.${deviceId}`
}

/** 版の時刻とカウンター（自動の版は、もとにしたふつうの版のもの） */
export function stampClock(stamp: string): Clock {
  return { t: parseInt(stamp.slice(0, T_WIDTH), 36), c: parseInt(stamp.slice(T_WIDTH + 1, T_WIDTH + 1 + C_WIDTH), 36) }
}

/** 版を作った端末（自動の版は、整えをした端末） */
export function stampAuthor(stamp: string): string {
  const i = stamp.lastIndexOf('~')
  return i >= 0 ? stamp.slice(i + 1) : stamp.slice(T_WIDTH + C_WIDTH + 2)
}

export function isAutoStamp(stamp: string): boolean {
  return stamp.includes('~')
}

/** もとの版のすぐあとの自動の版 */
export function autoStamp(base: string, deviceId: string): string {
  return `${base}~${deviceId}`
}

export function compareStamps(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** 時計を進める（新しい版を作るとき） */
export function tick(clock: Clock, nowMs: number): Clock {
  const now = Math.min(Math.max(0, Math.floor(nowMs)), T_MAX)
  if (now > clock.t) return { t: now, c: 0 }
  if (clock.c < C_MAX) return { t: clock.t, c: clock.c + 1 }
  return { t: clock.t + 1, c: 0 }
}

/** 見た版より、以後に作る版が必ず新しくなるように時計を合わせる */
export function observe(clock: Clock, seen: Clock): Clock {
  return seen.t > clock.t || (seen.t === clock.t && seen.c > clock.c) ? { t: seen.t, c: seen.c } : clock
}

/** 記録の日時から作る時計（同期を始めたときの、それまでの記録の版に使う）。未来の日時は今にする */
export function clockAt(iso: string, nowMs: number): Clock {
  const ms = Date.parse(iso)
  const t = Number.isFinite(ms) ? Math.min(Math.max(0, ms), Math.floor(nowMs)) : 0
  return { t, c: 0 }
}
