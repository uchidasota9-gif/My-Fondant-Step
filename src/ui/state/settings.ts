/** 端末ごとの設定（IndexedDB に保存）。 */
import { useLiveQuery } from 'dexie-react-hooks'
import { useCallback } from 'react'
import { db } from '../../db/db'
import { setSetting } from '../../db/repo'
import type { Season } from '../../domain/fuzzyDate'

export type SeasonTheme = 'auto' | Season
export type MoveConfirm = 'large' | 'always'

export interface Settings {
  seasonTheme: SeasonTheme
  moveConfirm: MoveConfirm
  lastBackupAt: string | null
  lastChangeAt: string | null
  installHintDismissedAt: string | null
  backupHintDismissedAt: string | null
  /** 曲の一斉登録で使う YouTube Data API キー（端末内のみ。バックアップに含めない） */
  youtubeApiKey: string | null
}

export const DEFAULT_SETTINGS: Settings = {
  seasonTheme: 'auto',
  moveConfirm: 'large',
  lastBackupAt: null,
  lastChangeAt: null,
  installHintDismissedAt: null,
  backupHintDismissedAt: null,
  youtubeApiKey: null,
}

export function useSettings(): Settings | null {
  const rows = useLiveQuery(() => db.settings.toArray(), [])
  if (!rows) return null
  const settings: Settings = { ...DEFAULT_SETTINGS }
  for (const row of rows) {
    if (row.key in settings) (settings as unknown as Record<string, unknown>)[row.key] = row.value
  }
  return settings
}

export function useSetSetting() {
  return useCallback(<K extends keyof Settings>(key: K, value: Settings[K]) => setSetting(db, key, value), [])
}
