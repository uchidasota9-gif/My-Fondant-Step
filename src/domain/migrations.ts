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
