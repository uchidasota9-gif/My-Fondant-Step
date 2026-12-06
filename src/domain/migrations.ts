import { type DatePoint, type FuzzyDate, formatFuzzyDate, validatePoint } from './fuzzyDate'

/**
 * 過去のデータ形式からの移行。
 *
 * 「当時の状況」（situation）は項目として廃止した。入力済みの内容が失われないよう、
 * 文章（body）の末尾に見出し付きで移す。DB の更新・古いバックアップの復元・下書きの再開で使う。
 */
export const SITUATION_HEADING = '（当時の状況）'

export function mergeSituationIntoBody(body: string, situation: unknown): string {
  const text = typeof situation === 'string' ? situation.trim() : ''
  if (!text) return body
  const head = body.replace(/\s+$/, '')
  return head ? `${head}\n\n${SITUATION_HEADING}\n${text}` : `${SITUATION_HEADING}\n${text}`
}

/** situation を持つかもしれない古い形式の思い出を、現在の形式にする */
export function withoutSituation<T extends { body: string; situation?: unknown }>(row: T): Omit<T, 'situation'> {
  const { situation, ...rest } = row
  return { ...rest, body: mergeSituationIntoBody(row.body, situation) }
}

/**
 * 「聴き始めた日」（曲の関連の listenedFrom）も項目として廃止した（2026-12-06）。
 * 入力済みの日付が失われないよう、その思い出の文章の末尾に
 * 「（チェリーを聴き始めた日：1996年4月）」のように1曲1行で移す。
 */
export function listenedFromNote(title: string, date: FuzzyDate): string {
  return `（${title.trim() || '曲'}を聴き始めた日：${formatFuzzyDate(date)}）`
}

export function appendNotes(body: string, notes: string[]): string {
  if (!notes.length) return body
  const head = body.replace(/\s+$/, '')
  return head ? `${head}\n\n${notes.join('\n')}` : notes.join('\n')
}

const PRECISIONS = ['day', 'month', 'season', 'year']

function readablePoint(value: unknown): value is DatePoint {
  if (!value || typeof value !== 'object') return false
  const p = value as DatePoint
  return PRECISIONS.includes(p.p) && validatePoint(p) === null
}

/** 日付として読めない値（壊れたデータ）は移さない。期間の前後関係までは問わない（読めれば残す） */
function readableDate(value: unknown): FuzzyDate | null {
  if (!value || typeof value !== 'object') return null
  const { start, end } = value as { start?: unknown; end?: unknown }
  if (!readablePoint(start)) return null
  if (end === undefined || end === null) return { start }
  return readablePoint(end) ? { start, end } : { start }
}

/** 思い出ごとの「聴き始めた日」のメモ（曲の並び順どおり） */
export function listenedFromNotes(
  links: { memoryId: string; musicId: string; order: number; listenedFrom?: unknown }[],
  titleOf: (musicId: string) => string | undefined,
): Map<string, string[]> {
  const notes = new Map<string, string[]>()
  for (const l of [...links].sort((a, b) => a.order - b.order)) {
    const date = readableDate(l.listenedFrom)
    if (!date) continue
    const list = notes.get(l.memoryId) ?? []
    list.push(listenedFromNote(titleOf(l.musicId) ?? '', date))
    notes.set(l.memoryId, list)
  }
  return notes
}

/** 古い形式の思い出と曲の関連を、現在の形式にする（聴き始めた日を文章へ移し、項目を消す） */
export function withoutListenedFrom<M extends { id: string; body: string }, L extends { memoryId: string; musicId: string; order: number; listenedFrom?: unknown }>(
  memories: M[],
  links: L[],
  titleOf: (musicId: string) => string | undefined,
): { memories: M[]; links: Omit<L, 'listenedFrom'>[] } {
  const notes = listenedFromNotes(links, titleOf)
  return {
    memories: memories.map((m) => (notes.has(m.id) ? { ...m, body: appendNotes(m.body, notes.get(m.id)!) } : m)),
    links: links.map(({ listenedFrom: _drop, ...rest }) => rest),
  }
}
