/**
 * 同期の状態（画面用）。
 * 同期はどのタブ・ウィンドウで動いていても、状態を DB（syncState）に置くので、DB から読む。
 */
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/db'
import { KEEP_DAYS } from '../../db/trash'
import { SYNC_AVAILABLE } from '../../sync/config'
import { API_DISABLED_MESSAGE, AuthError, DriveError, NetworkError } from '../../sync/drive'
import type { PushState, RemoteRecord, SyncPhase, SyncStatus } from '../../sync/engine'

/** 同期を使っている段階（Google とつながり、合言葉を入れ終えている） */
const ACTIVE: SyncPhase[] = ['idle', 'syncing', 'offline', 'error', 'update-required']

export function isSyncActive(phase: SyncPhase): boolean {
  return ACTIVE.includes(phase)
}

/** Google とつながっている（合言葉の入力待ちなども含む）。この端末の変更は、いずれほかの端末に届く */
export function isSyncLinked(phase: SyncPhase): boolean {
  return phase !== 'off' && phase !== 'unavailable'
}

/** 状態を読み込むまで・まだ一度も同期を使っていないとき */
const INITIAL_STATUS: SyncStatus = {
  phase: SYNC_AVAILABLE ? 'off' : 'unavailable',
  email: null,
  lastSyncAt: null,
  progress: null,
  message: null,
}

/** 保存してある同期の状態（読み込んでいる間は undefined） */
export function useSavedSyncStatus(): SyncStatus | undefined {
  const saved = useLiveQuery(async () => (SYNC_AVAILABLE ? ((await db.syncState.get('status'))?.value ?? null) : null), [])
  if (saved === undefined) return undefined
  return (saved as SyncStatus | null) ?? INITIAL_STATUS
}

export function useSyncStatus(): SyncStatus {
  return useSavedSyncStatus() ?? INITIAL_STATUS
}

/** この端末が Google とつながっているか（削除や復元の確認の文に使う） */
export function useSyncLinked(): boolean {
  return isSyncLinked(useSyncStatus().phase)
}

export interface SyncDevices {
  /** ほかの端末（端末ID → 最後に読んだ同期ファイルの情報） */
  remote: Record<string, RemoteRecord>
  /** この端末が最後に記録を送った日時 */
  pushedAt: string | null
}

export function useSyncDevices(): SyncDevices | undefined {
  return useLiveQuery(async () => {
    const [remote, push] = await Promise.all([db.syncState.get('remote'), db.syncState.get('push')])
    return {
      remote: (remote?.value ?? {}) as Record<string, RemoteRecord>,
      pushedAt: (push?.value as PushState | undefined)?.at ?? null,
    }
  }, [])
}

/** 削除の確認に添える文 */
export function deletionNote(linked: boolean): string {
  return `削除した記録は、設定の「最近削除した記録」に${KEEP_DAYS}日間残り、元に戻せます。${linked ? '同期しているほかの端末からも削除されます。' : ''}`
}

/** 同期の操作が失敗したときに出す文 */
export function describeSyncError(e: unknown): string {
  if (e instanceof NetworkError) return 'インターネットにつながっていません。つながってから、もう一度お試しください。'
  if (e instanceof AuthError) return e.message
  if (e instanceof DriveError) {
    if (e.apiDisabled) return API_DISABLED_MESSAGE
    if (e.quotaExceeded) return 'Google ドライブの空き容量が足りません。'
    return e.message
  }
  return e instanceof Error ? e.message : '失敗しました。'
}

const pad = (n: number) => String(n).padStart(2, '0')

/** 同期の日時（今日なら時刻だけ） */
export function formatSyncTime(iso: string | null, now = new Date()): string {
  if (!iso) return 'まだありません'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return 'まだありません'
  const time = `${d.getHours()}:${pad(d.getMinutes())}`
  if (d.toDateString() === now.toDateString()) return time
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日 ${time}`
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${time}`
}

export type IndicatorTone = 'ok' | 'busy' | 'off' | 'warn'

/** 同期の状態の短い表示（左のメニュー・上の帯）。同期を使っていなければ null */
export function indicatorView(status: SyncStatus): { label: string; tone: IndicatorTone } | null {
  switch (status.phase) {
    case 'unavailable':
    case 'off':
      return null
    case 'idle':
      return { label: status.lastSyncAt ? `同期済み ${formatSyncTime(status.lastSyncAt)}` : '同期しています', tone: 'ok' }
    case 'syncing':
      return {
        label: status.progress ? `同期中（写真 ${status.progress.done}/${status.progress.total}）` : '同期中…',
        tone: 'busy',
      }
    case 'offline':
      return { label: 'オフライン', tone: 'off' }
    case 'error':
      return { label: '同期できませんでした', tone: 'warn' }
    case 'relink':
      return { label: 'Google とつなぎ直してください', tone: 'warn' }
    case 'needs-passphrase':
      return { label: '合言葉を入れてください', tone: 'warn' }
    case 'needs-new-passphrase':
      return { label: '合言葉を決めてください', tone: 'warn' }
    case 'vault-changed':
      return { label: '新しい合言葉を入れてください', tone: 'warn' }
    case 'update-required':
      return { label: 'アプリの更新が必要です', tone: 'warn' }
  }
}
