/**
 * アプリで使う同期のしくみ（1つだけ作る）。
 * Google の OAuth クライアントが設定されていない版では、同期の項目を出さない。
 */
import { db } from '../db/db'
import { APP_VERSION } from '../version'
import { SyncEngine } from './engine'
import { SyncScheduler } from './scheduler'

const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim() ?? ''
const clientSecret = import.meta.env.VITE_GOOGLE_CLIENT_SECRET?.trim() ?? ''

/** ドライブのファイル名の頭（試験版は公開版のデータに触れない） */
export const SYNC_NS = import.meta.env.VITE_SYNC_NS?.trim() || 'fs1'

/** この版で同期を使えるか */
export const SYNC_AVAILABLE = clientId !== '' && clientSecret !== ''

export const syncEngine = new SyncEngine(db, {
  ns: SYNC_NS,
  client: SYNC_AVAILABLE ? { clientId, clientSecret } : null,
  appVersion: APP_VERSION,
})

export const syncScheduler = new SyncScheduler(syncEngine, db)
