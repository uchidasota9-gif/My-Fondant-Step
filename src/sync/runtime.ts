/**
 * アプリで使う同期のしくみ（1つだけ作る）。
 * 起動を軽くするため、起動のあとで読み込む（main.tsx・設定の画面から）。
 */
import { db } from '../db/db'
import { APP_VERSION } from '../version'
import { GOOGLE_CLIENT, SYNC_AVAILABLE, SYNC_NS } from './config'
import { SyncEngine } from './engine'
import { LinkFlow } from './link'
import { SyncScheduler } from './scheduler'

export const syncEngine = new SyncEngine(db, {
  ns: SYNC_NS,
  client: GOOGLE_CLIENT,
  appVersion: APP_VERSION,
})

export const syncScheduler = new SyncScheduler(syncEngine, db)

/** Google とつなぐ手順。同じ同期につなぎ直したとき（合言葉が要らないとき）は、すぐ同期する */
export const linkFlow = new LinkFlow(syncEngine, db, {
  onLinked: () => {
    if (syncEngine.getStatus().phase === 'idle') void syncScheduler.syncNow()
  },
})

/** 起動時に1回：同期を始め、Google とつなぐ途中だったら続きから確かめる */
export async function startSync(): Promise<void> {
  if (!SYNC_AVAILABLE) return
  await syncScheduler.start()
  await linkFlow.resume()
}
