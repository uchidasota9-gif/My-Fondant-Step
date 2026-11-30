/**
 * データを失わないための案内（タイムラインの上に控えめに表示）。
 * - iPhone の Safari で開いている場合：ホーム画面への追加を勧める
 * - バックアップが古い場合：バックアップを勧める
 */
import { Link } from 'react-router'
import { useArchive } from '../state/archive'
import { useSetSetting, useSettings } from '../state/settings'
import s from './Notices.module.css'

const DAY = 86_400_000

export function isIOS(): boolean {
  return /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

export function isStandalone(): boolean {
  return (
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches
  )
}

function daysSince(iso: string | null): number {
  return iso ? Math.floor((Date.now() - Date.parse(iso)) / DAY) : Infinity
}

export function Notices() {
  const archive = useArchive()
  const settings = useSettings()
  const set = useSetSetting()
  if (!archive || !settings) return null
  const count = archive.snapshot.memories.length
  const now = new Date().toISOString()

  const showInstall = isIOS() && !isStandalone() && daysSince(settings.installHintDismissedAt) > 30
  const backupAge = daysSince(settings.lastBackupAt)
  const changedSinceBackup =
    settings.lastChangeAt !== null && (settings.lastBackupAt === null || settings.lastChangeAt > settings.lastBackupAt)
  const showBackup =
    count > 0 &&
    changedSinceBackup &&
    (settings.lastBackupAt === null ? count >= 3 : backupAge >= 14) &&
    daysSince(settings.backupHintDismissedAt) >= 3

  if (!showInstall && !showBackup) return null
  return (
    <div className={s.notices}>
      {showInstall && (
        <div className={s.notice}>
          <p>
            Safari で開いたままだと、しばらく使わないうちに端末内のデータが消えることがあります。共有ボタンから「ホーム画面に追加」して使うと、より確実に残ります。
          </p>
          <button type="button" onClick={() => set('installHintDismissedAt', now)}>
            閉じる
          </button>
        </div>
      )}
      {showBackup && (
        <div className={s.notice}>
          <p>
            {settings.lastBackupAt === null
              ? 'まだバックアップがありません。写真を含めて1つのファイルに保存できます。'
              : `最後のバックアップから${backupAge}日経っています。`}
          </p>
          <div className={s.noticeActions}>
            <Link to="/settings#backup">バックアップする</Link>
            <button type="button" onClick={() => set('backupHintDismissedAt', now)}>
              あとで
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
