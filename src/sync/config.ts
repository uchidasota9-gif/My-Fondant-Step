/**
 * 同期の設定（ビルドのときに決まる値）。
 * 同期のしくみ本体（runtime）は起動のあとで読み込むので、最初の読み込みに要るものだけをここに置く。
 * Google の OAuth クライアントが設定されていない版では、同期の項目を出さない。
 */
import type { GoogleClient } from './oauth'

const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim() ?? ''
const clientSecret = import.meta.env.VITE_GOOGLE_CLIENT_SECRET?.trim() ?? ''

/** この版で同期を使えるか */
export const SYNC_AVAILABLE = clientId !== '' && clientSecret !== ''

export const GOOGLE_CLIENT: GoogleClient | null = SYNC_AVAILABLE ? { clientId, clientSecret } : null

/** ドライブのファイル名の頭（試験版は公開版のデータに触れない） */
export const SYNC_NS = import.meta.env.VITE_SYNC_NS?.trim() || 'fs1'
