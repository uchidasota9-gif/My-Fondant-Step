/** 設定：季節テーマ・移動の確認・同期・最近削除した記録・以前の内容・バックアップと復元・保存状況 */
import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router'
import { type BackupResult, createBackup } from '../../backup/export'
import {
  applyImport,
  BackupError,
  type ConflictPolicy,
  type ImportMode,
  type ImportPlan,
  type ParsedBackup,
  planImport,
  readBackupFiles,
  readLocalState,
} from '../../backup/restore'
import { db } from '../../db/db'
import { cleanupOrphans, setSetting } from '../../db/repo'
import { SEASON_LABEL, seasonOfDate } from '../../domain/fuzzyDate'
import { IS_TEST_VERSION } from '../../flavor'
import { SYNC_AVAILABLE } from '../../sync/config'
import { APP_VERSION } from '../../version'
import { useFeedback } from '../components/Feedback'
import { YouTubeKeyEditor } from '../components/YouTubeKeyEditor'
import { isIOS, isStandalone } from '../layout/Notices'
import { useArchive } from '../state/archive'
import { formatBytes, requestPersist, storageStatus } from '../state/persist'
import { type SeasonTheme, useSetSetting, useSettings } from '../state/settings'
import { useSyncLinked } from '../state/sync'
import f from '../styles/forms.module.css'
import s from './SettingsPage.module.css'
import { SyncSection } from './SyncSettings'
import { HistorySection, TrashSection } from './TrashSettings'

function formatDateTime(iso: string | null): string {
  if (!iso) return 'まだありません'
  return new Date(iso).toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function SettingsPage() {
  const settings = useSettings()
  const set = useSetSetting()
  const location = useLocation()

  useEffect(() => {
    if (location.hash) {
      const el = document.getElementById(location.hash.slice(1))
      el?.scrollIntoView({ block: 'start' })
    }
  }, [location.hash])

  if (!settings) return <p className={s.loading}>読み込んでいます…</p>
  const autoSeason = SEASON_LABEL[seasonOfDate()]

  return (
    <div className={s.page}>
      <h1 className={s.title}>設定</h1>

      <section className={s.section}>
        <h2 className={s.heading}>季節のテーマ</h2>
        <p className={s.text}>アクセントの色合いを季節に合わせて控えめに変えます。自動では今の季節（{autoSeason}）になります。</p>
        <div className={f.segmented} role="group" aria-label="季節のテーマ">
          {(
            [
              ['auto', '自動'],
              ['spring', '春'],
              ['summer', '夏'],
              ['autumn', '秋'],
              ['winter', '冬'],
            ] as [SeasonTheme, string][]
          ).map(([id, label]) => (
            <button key={id} type="button" aria-pressed={settings.seasonTheme === id} onClick={() => set('seasonTheme', id)}>
              {label}
            </button>
          ))}
        </div>
      </section>

      <section className={s.section}>
        <h2 className={s.heading}>並び替えの確認</h2>
        <p className={s.text}>ドラッグで移動したときに「移動しますか？」と確認するかどうか。どちらの場合も、移動直後に元に戻せます。</p>
        <label className={f.check}>
          <input type="radio" name="moveConfirm" checked={settings.moveConfirm === 'large'} onChange={() => set('moveConfirm', 'large')} />
          大きな移動のときだけ確認する（年・冬の帯をまたぐ、5件以上離れる）
        </label>
        <label className={f.check}>
          <input type="radio" name="moveConfirm" checked={settings.moveConfirm === 'always'} onChange={() => set('moveConfirm', 'always')} />
          毎回確認する
        </label>
      </section>

      <section className={s.section}>
        <h2 className={s.heading}>曲の一斉登録（YouTube）</h2>
        <p className={s.text}>「曲 → まとめて登録」で YouTube のプレイリストの URL から曲を読み込むときに使う API キーです。</p>
        <YouTubeKeyEditor />
      </section>

      <SyncSection />
      <TrashSection />
      <HistorySection />
      <BackupSection lastBackupAt={settings.lastBackupAt} />
      <RestoreSection />
      <StorageSection />

      <section className={s.section}>
        <h2 className={s.heading}>このアプリについて</h2>
        <p className={s.text}>
          Fondant Step {APP_VERSION}
          {IS_TEST_VERSION && '（試験版）'}
          <br />
          思い出・曲・写真はこの端末の中に保存されます。
          {SYNC_AVAILABLE &&
            '同期を使うときだけ、合言葉で暗号化してから、あなたの Google ドライブ（このアプリ専用の見えない場所）に保存します（Google にも内容は読めません）。'}
          曲を検索するときだけ、検索語が Apple（iTunes Search API）に送られます。プレイリストから一斉登録するときだけ、プレイリストの ID と API キーが Google（YouTube Data API）に送られます。検索で表示するジャケット画像は Apple から表示しているだけで、端末やバックアップには保存しません。
        </p>
        {IS_TEST_VERSION && (
          <p className={s.note}>
            これは試験版です（公開する前の機能を試すための版）。記録は公開版とは別に、この端末の中に保存します。同期のデータも、公開版とは別のファイルとしてドライブに保存します。公開版の記録には影響しません。
          </p>
        )}
      </section>
    </div>
  )
}

function BackupSection({ lastBackupAt }: { lastBackupAt: string | null }) {
  const archive = useArchive()
  const { toast } = useFeedback()
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [result, setResult] = useState<BackupResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const canShare = (files: File[]) => typeof navigator.canShare === 'function' && navigator.canShare({ files })

  const create = async () => {
    setError(null)
    setResult(null)
    setProgress({ done: 0, total: 0 })
    try {
      const r = await createBackup(db, { onProgress: setProgress })
      setResult(r)
    } catch (e) {
      setError(`バックアップを作成できませんでした：${(e as Error).message}`)
    } finally {
      setProgress(null)
    }
  }

  // バックアップに含まれるのは「作成」を押した時点のデータなので、その時刻を記録する
  const markSaved = () => (result ? setSetting(db, 'lastBackupAt', result.createdAt) : Promise.resolve())

  const share = async () => {
    if (!result) return
    try {
      await navigator.share({ files: result.files, title: 'Fondant Step のバックアップ' })
      await markSaved()
      toast({ message: 'バックアップを保存しました' })
    } catch (e) {
      if ((e as Error).name !== 'AbortError') toast({ message: '共有できませんでした。「ダウンロード」をお試しください', tone: 'error' })
    }
  }

  const download = async () => {
    if (!result) return
    for (const file of result.files) {
      const url = URL.createObjectURL(file)
      const a = document.createElement('a')
      a.href = url
      a.download = file.name
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
      await new Promise((r) => setTimeout(r, 400))
    }
    await markSaved()
    toast({ message: 'ダウンロードを開始しました。保存先を確認してください' })
  }

  return (
    <section className={s.section} id="backup">
      <h2 className={s.heading}>バックアップ</h2>
      <p className={s.text}>
        思い出・曲・期間グループ・写真・並び順など、すべてのデータを ZIP ファイルにまとめて保存します。機種変更や、ブラウザのデータが消えたときに復元できます。
      </p>
      <p className={s.meta}>最後のバックアップ：{formatDateTime(lastBackupAt)}</p>
      {archive && (
        <p className={s.meta}>
          現在のデータ：思い出 {archive.snapshot.memories.length}件・曲 {archive.snapshot.music.length}曲・グループ {archive.snapshot.groups.length}件・写真{' '}
          {archive.snapshot.photos.filter((p) => p.ownerType !== 'draft').length}枚
        </p>
      )}
      <button type="button" className={f.primary} onClick={create} disabled={progress !== null}>
        {progress ? `作成しています…（写真 ${progress.done}/${progress.total}）` : 'バックアップを作成'}
      </button>
      {error && <p className={s.error}>{error}</p>}
      {result && (
        <div className={s.result}>
          <p>
            作成しました（{formatBytes(result.totalBytes)}
            {result.files.length > 1 ? `、${result.files.length}個のファイル` : ''}）。保存先を選んでください。
          </p>
          <ul className={s.fileList}>
            {result.files.map((file) => (
              <li key={file.name}>{file.name}</li>
            ))}
          </ul>
          {result.files.length > 1 && <p className={s.note}>大きいため分割しました。復元するときは、すべてのファイルを一緒に選んでください。</p>}
          <div className={s.actions}>
            {canShare(result.files) && (
              <button type="button" className={f.primary} onClick={share}>
                共有して保存
              </button>
            )}
            <button type="button" className={f.button} onClick={download}>
              ダウンロード
            </button>
          </div>
          {isIOS() && <p className={s.note}>iPhone では「共有して保存」→「"ファイル"に保存」で、iCloud Drive などに保存できます。</p>}
        </div>
      )}
    </section>
  )
}

function RestoreSection() {
  const { toast, confirm } = useFeedback()
  const linked = useSyncLinked()
  const input = useRef<HTMLInputElement>(null)
  /** 同期しているときの置き換え：すべての端末が置き換わることを確かめた */
  const [understood, setUnderstood] = useState(false)
  const [parsed, setParsed] = useState<ParsedBackup | null>(null)
  const [mode, setMode] = useState<ImportMode>('merge')
  const [policy, setPolicy] = useState<ConflictPolicy>('newer')
  const [plan, setPlan] = useState<ImportPlan | null>(null)
  const [localCounts, setLocalCounts] = useState<{ memories: number; photos: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    if (!parsed) return
    let alive = true
    readLocalState(db).then((local) => {
      if (!alive) return
      setLocalCounts({ memories: local.memories.length, photos: local.photos.filter((p) => p.ownerType !== 'draft').length })
      setPlan(planImport(local, parsed, mode, policy))
    })
    return () => {
      alive = false
    }
  }, [parsed, mode, policy])

  const reset = () => {
    setParsed(null)
    setPlan(null)
    setError(null)
    setUnderstood(false)
    if (input.current) input.current.value = ''
  }

  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return
    setError(null)
    setParsed(null)
    setBusy('バックアップを確認しています…')
    try {
      setParsed(await readBackupFiles(Array.from(files)))
    } catch (e) {
      setError(e instanceof BackupError ? e.message : `読み込めませんでした：${(e as Error).message}`)
    } finally {
      setBusy(null)
    }
  }

  const run = async () => {
    if (!parsed || !plan) return
    const ok = await confirm({
      title:
        mode === 'replace'
          ? linked
            ? 'すべての端末のデータを置き換えますか？'
            : 'この端末のデータを置き換えますか？'
          : 'バックアップの内容を追加しますか？',
      message:
        mode === 'replace' ? (
          <>
            <p>
              この端末の思い出{localCounts?.memories ?? 0}件・写真{localCounts?.photos ?? 0}枚は、バックアップの内容に置き換わります（バックアップにない記録は「最近削除した記録」に30日間残ります）。入力途中の下書きは削除されます。
            </p>
            {linked && <p>同期しているため、ほかの端末の記録も、この内容に置き換わります。</p>}
          </>
        ) : linked ? (
          '既存のデータは削除されません。追加した記録は、同期しているほかの端末にも届きます。'
        ) : (
          '既存のデータは削除されません。'
        ),
      confirmLabel: mode === 'replace' ? '置き換える' : '追加する',
      danger: mode === 'replace',
    })
    if (!ok) return
    setBusy('復元しています…')
    try {
      // 計画を立てた後に端末のデータが変わっていても正しく反映されるよう、直前に作り直す
      const fresh = planImport(await readLocalState(db), parsed, mode, policy)
      await applyImport(db, fresh, parsed, { onProgress: (done, total) => setBusy(`写真を書き込んでいます…（${done}/${total}）`) })
    } catch (e) {
      setError(`復元できませんでした。端末のデータは変更されていません。（${(e as Error).message}）`)
      setBusy(null)
      return
    }
    // ここまでで復元は完了している。後片付けの失敗は復元の失敗ではない
    await cleanupOrphans(db).catch(() => undefined)
    toast({ message: '復元しました' })
    reset()
    setBusy(null)
  }

  const c = parsed?.data
  return (
    <section className={s.section} id="restore">
      <h2 className={s.heading}>復元</h2>
      <p className={s.text}>バックアップの ZIP ファイルを選ぶと、内容を確認してから復元できます。分割されたバックアップは、すべてのファイルを一緒に選んでください。</p>
      {!parsed && (
        <label className={f.button}>
          バックアップファイルを選ぶ
          <input ref={input} type="file" accept=".zip,application/zip" multiple className="visually-hidden" onChange={(e) => onFiles(e.target.files)} disabled={busy !== null} />
        </label>
      )}
      {busy && <p className={s.meta} aria-live="polite">{busy}</p>}
      {error && <p className={s.error}>{error}</p>}
      {parsed && c && (
        <div className={s.result}>
          <p className={s.resultTitle}>バックアップの内容</p>
          <p className={s.meta}>
            作成日時：{formatDateTime(parsed.createdAt)}（アプリ {parsed.appVersion}）
            <br />
            思い出 {c.memories.length}件・曲 {c.music.length}曲・グループ {c.groups.length}件・写真 {c.photos.length}枚・前後関係 {c.relations.length}件
            {(c.folders?.length ?? 0) > 0 && `・フォルダ ${c.folders!.length}件`}
          </p>
          {parsed.warnings.length > 0 && (
            <ul className={s.warnings}>
              {parsed.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}

          <fieldset className={s.fieldset}>
            <legend className={s.resultTitle}>復元の方法</legend>
            <label className={f.check}>
              <input type="radio" name="mode" checked={mode === 'merge'} onChange={() => setMode('merge')} />
              この端末のデータに追加する（既存のデータは残す）
            </label>
            <label className={f.check}>
              <input type="radio" name="mode" checked={mode === 'replace'} onChange={() => setMode('replace')} />
              この端末のデータをバックアップの内容に置き換える
            </label>
          </fieldset>

          {mode === 'merge' && (
            <label className={f.field}>
              <span className={f.label}>同じ記録で内容が違う場合</span>
              <select className={f.select} value={policy} onChange={(e) => setPolicy(e.target.value as ConflictPolicy)}>
                <option value="newer">新しく編集された方を使う</option>
                <option value="local">この端末の内容を使う</option>
                <option value="backup">バックアップの内容を使う</option>
              </select>
            </label>
          )}

          {plan && (
            <div className={mode === 'replace' ? s.warnBox : s.planBox}>
              {mode === 'replace' ? (
                <>
                  <p>
                    この端末の思い出{localCounts?.memories ?? 0}件・写真{localCounts?.photos ?? 0}枚は、バックアップの内容（思い出{c.memories.length}件・写真{c.photos.length}枚）に置き換わります。バックアップにない記録は「最近削除した記録」に30日間残ります。必要なら、先に上の「バックアップを作成」で今のデータを保存してください。
                  </p>
                  {linked && (
                    <p>
                      <strong>同期を使っているため、同期しているすべての端末の記録が、バックアップの内容に置き換わります。</strong>
                      バックアップにない記録は、各端末の「最近削除した記録」に30日間残ります。
                    </p>
                  )}
                </>
              ) : (
                <p>
                  追加：思い出 {plan.stats.added.memories}件・曲 {plan.stats.added.music}曲・グループ {plan.stats.added.groups}件・写真 {plan.stats.added.photos}枚・関連付け {plan.stats.added.links}件
                  {plan.stats.added.folders > 0 && `・フォルダ ${plan.stats.added.folders}件`}
                  <br />
                  同じ内容でスキップ：{plan.stats.identical}件
                  {plan.stats.mergedMusic > 0 && <>　／　同じ曲として統合：{plan.stats.mergedMusic}曲</>}
                  {plan.stats.conflictsUsedBackup + plan.stats.conflictsKeptLocal > 0 && (
                    <>
                      <br />
                      内容が違う記録：{plan.stats.conflictsUsedBackup + plan.stats.conflictsKeptLocal}件（バックアップを使用 {plan.stats.conflictsUsedBackup}／端末を維持 {plan.stats.conflictsKeptLocal}）
                    </>
                  )}
                  {plan.stats.droppedRelations > 0 && (
                    <>
                      <br />
                      矛盾するため取り込まない前後関係：{plan.stats.droppedRelations}件
                    </>
                  )}
                  {linked && (
                    <>
                      <br />
                      追加した記録は、同期しているほかの端末にも届きます。
                    </>
                  )}
                </p>
              )}
            </div>
          )}

          {mode === 'replace' && linked && (
            <label className={f.check} style={{ alignItems: 'flex-start' }}>
              <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
              <span>同期しているすべての端末の記録が置き換わることを理解しました</span>
            </label>
          )}
          <div className={s.actions}>
            <button
              type="button"
              className={mode === 'replace' ? f.danger : f.primary}
              onClick={run}
              disabled={!plan || busy !== null || (mode === 'replace' && linked && !understood)}
            >
              {mode === 'replace' ? '置き換えて復元' : '追加して復元'}
            </button>
            <button type="button" className={f.ghost} onClick={reset} disabled={busy !== null}>
              やめる
            </button>
          </div>
        </div>
      )}
    </section>
  )
}

function StorageSection() {
  const { toast } = useFeedback()
  const [status, setStatus] = useState<Awaited<ReturnType<typeof storageStatus>> | null>(null)
  const refresh = () => storageStatus().then(setStatus)
  useEffect(() => {
    refresh()
  }, [])
  return (
    <section className={s.section}>
      <h2 className={s.heading}>端末への保存</h2>
      <p className={s.meta}>
        使用量：{formatBytes(status?.usage ?? null)}
        <br />
        保持の状態：{status?.persisted === true ? '保持されます（ブラウザが自動で削除しません）' : status?.persisted === false ? '通常（空き容量が少ないと削除される場合があります）' : '確認できません'}
      </p>
      {status?.persisted === false && (
        <button
          type="button"
          className={`${f.button} ${f.small}`}
          onClick={async () => {
            const ok = await requestPersist()
            await refresh()
            toast({ message: ok ? '保持されるようになりました' : 'ブラウザが許可しませんでした。ホーム画面に追加して使うと許可されやすくなります' })
          }}
        >
          データを保持するよう依頼する
        </button>
      )}
      {isIOS() && !isStandalone() && (
        <p className={s.note}>iPhone の Safari では、共有ボタンから「ホーム画面に追加」して使うと、データがより確実に残ります。どの場合も、定期的なバックアップをおすすめします。</p>
      )}
      <div style={{ marginTop: 12 }}>
        <button
          type="button"
          className={`${f.ghost} ${f.small}`}
          style={{ paddingLeft: 0 }}
          onClick={async () => {
            const n = await cleanupOrphans(db)
            toast({ message: n ? `不要なデータを${n}件整理しました` : '問題は見つかりませんでした' })
            refresh()
          }}
        >
          データを点検する
        </button>
      </div>
    </section>
  )
}
