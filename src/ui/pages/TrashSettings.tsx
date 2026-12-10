/**
 * 設定の「最近削除した記録」と「以前の内容」（どちらも30日間この端末に残す）。
 * 最近削除した記録は、同期を使っていなくても使える。
 */
import { useLiveQuery } from 'dexie-react-hooks'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { KIND_LABEL, readAggregate } from '../../db/aggregates'
import { db } from '../../db/db'
import {
  deleteHistoryEntries,
  deleteTrashEntries,
  type HistoryEntry,
  type HistoryReason,
  KEEP_DAYS,
  restoreFromHistory,
  restoreFromTrash,
  type TrashEntry,
  type TrashOrigin,
} from '../../db/trash'
import { useFeedback } from '../components/Feedback'
import { blockedReason, changedFields, daysLeft, describeAggregate, pathOfKey } from '../state/aggregateView'
import { useArchive } from '../state/archive'
import { formatSyncTime, useSyncLinked } from '../state/sync'
import f from '../styles/forms.module.css'
import s from './SettingsPage.module.css'

/** 最初に表示する件数 */
const PAGE = 30

const ORIGIN_LABEL: Record<TrashOrigin, string | null> = {
  local: null,
  remote: 'ほかの端末で削除されました',
  restore: 'バックアップから置き換えて復元したときに外れた記録です',
  merged: '同じ曲を1つにまとめたときに外れた曲です（この曲に設定していた画像を残しています）',
}

const REASON_LABEL: Record<HistoryReason, string> = {
  conflict: 'ほかの端末の変更と重なったときの、この端末の内容',
  overwrite: '編集画面で上書きする前の内容',
  restored: '以前の内容に戻す前の内容',
}

// ───────────────────────── 最近削除した記録 ─────────────────────────

export function TrashSection() {
  const entries = useLiveQuery(() => db.trash.orderBy('deletedAt').reverse().toArray(), [])
  const archive = useArchive()
  const linked = useSyncLinked()
  const navigate = useNavigate()
  const { toast, confirm } = useFeedback()
  const [limit, setLimit] = useState(PAGE)
  const [busy, setBusy] = useState(false)
  // 残りの日数の計算に使う（日単位なので、開いた時刻で十分）
  const [now] = useState(() => Date.now())

  const restore = async (entry: TrashEntry) => {
    setBusy(true)
    try {
      const result = await restoreFromTrash(db, entry.id)
      if (!result.ok) {
        toast({ message: result.reason, tone: 'error' })
        return
      }
      const path = pathOfKey(result.key)
      toast({ message: `「${entry.title}」を元に戻しました`, action: path ? { label: '開く', onClick: () => navigate(path) } : undefined })
    } catch (e) {
      toast({ message: `元に戻せませんでした：${(e as Error).message}`, tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const remove = async (entry: TrashEntry) => {
    const ok = await confirm({
      title: `「${entry.title}」を完全に削除しますか？`,
      message: `元に戻せなくなります。${linked ? 'ほかの端末の「最近削除した記録」からは消えません。' : ''}`,
      confirmLabel: '完全に削除',
      danger: true,
    })
    if (!ok) return
    await deleteTrashEntries(db, [entry.id])
  }

  const removeAll = async () => {
    if (!entries?.length) return
    const ok = await confirm({
      title: `最近削除した記録${entries.length}件を、すべて完全に削除しますか？`,
      message: `元に戻せなくなります。${linked ? 'ほかの端末の「最近削除した記録」からは消えません。' : ''}`,
      confirmLabel: 'すべて完全に削除',
      danger: true,
    })
    if (!ok) return
    await deleteTrashEntries(db, entries.map((e) => e.id))
    toast({ message: '最近削除した記録を空にしました' })
  }

  return (
    <section className={s.section} id="trash">
      <h2 className={s.heading}>最近削除した記録</h2>
      <p className={s.text}>
        削除した思い出・曲・期間グループ・フォルダは、写真も含めて{KEEP_DAYS}日間ここに残り、元に戻せます。{KEEP_DAYS}日を過ぎると自動で消えます。
        {linked && '元に戻すと、同期しているほかの端末にも戻ります。'}
      </p>
      {entries && entries.length === 0 && <p className={s.meta}>最近削除した記録はありません。</p>}
      {entries && entries.length > 0 && (
        <>
          <ul className={s.entries}>
            {entries.slice(0, limit).map((entry) => {
              const blocked = archive ? blockedReason(entry, archive) : null
              const left = daysLeft(entry.deletedAt, now)
              const origin = ORIGIN_LABEL[entry.origin]
              return (
                <li key={entry.id} className={s.entry}>
                  <p className={s.entryTitle}>
                    <span className={s.kind}>{KIND_LABEL[entry.kind]}</span>
                    <span>{entry.title}</span>
                  </p>
                  <p className={s.meta}>
                    {formatSyncTime(entry.deletedAt)}に削除・{left > 0 ? `あと${left}日残ります` : 'まもなく消えます'}
                    {entry.photoIds.length > 0 && `・写真${entry.photoIds.length}枚`}
                  </p>
                  {origin && <p className={s.note}>{origin}</p>}
                  {blocked && <p className={s.note}>{blocked}</p>}
                  <div className={s.actions}>
                    <button
                      type="button"
                      className={`${f.button} ${f.small}`}
                      disabled={busy || !archive || blocked !== null}
                      onClick={() => restore(entry)}
                    >
                      元に戻す
                    </button>
                    <button type="button" className={`${f.ghost} ${f.small}`} disabled={busy} onClick={() => remove(entry)}>
                      完全に削除
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
          <div className={s.actions}>
            {entries.length > limit && (
              <button type="button" className={`${f.ghost} ${f.small}`} style={{ paddingLeft: 0 }} onClick={() => setLimit(entries.length)}>
                残りの{entries.length - limit}件も表示する
              </button>
            )}
            <button type="button" className={`${f.ghost} ${f.small} ${s.dangerLink}`} disabled={busy} onClick={removeAll}>
              すべて完全に削除する
            </button>
          </div>
        </>
      )}
    </section>
  )
}

// ───────────────────────── 以前の内容 ─────────────────────────

/** 以前の内容（残っているときだけ出す） */
export function HistorySection() {
  const entries = useLiveQuery(() => db.history.orderBy('savedAt').reverse().toArray(), [])
  const { toast, confirm } = useFeedback()
  const [limit, setLimit] = useState(PAGE)
  if (!entries?.length) return null

  const removeAll = async () => {
    const ok = await confirm({
      title: `以前の内容${entries.length}件を、すべて削除しますか？`,
      message: '削除すると、その内容には戻せなくなります。いまの記録は変わりません。',
      confirmLabel: 'すべて削除',
      danger: true,
    })
    if (!ok) return
    await deleteHistoryEntries(db, entries.map((e) => e.id))
    toast({ message: '以前の内容を削除しました' })
  }

  return (
    <section className={s.section} id="history">
      <h2 className={s.heading}>以前の内容</h2>
      <p className={s.text}>
        ほかの端末の変更と重なったときのこの端末の内容や、上書きする前の内容を、{KEEP_DAYS}日間残しています。必要なら、その内容に戻せます。
      </p>
      <ul className={s.entries}>
        {entries.slice(0, limit).map((entry) => (
          <HistoryItem key={entry.id} entry={entry} />
        ))}
      </ul>
      <div className={s.actions}>
        {entries.length > limit && (
          <button type="button" className={`${f.ghost} ${f.small}`} style={{ paddingLeft: 0 }} onClick={() => setLimit(entries.length)}>
            残りの{entries.length - limit}件も表示する
          </button>
        )}
        <button type="button" className={`${f.ghost} ${f.small} ${s.dangerLink}`} onClick={removeAll}>
          すべて削除する
        </button>
      </div>
    </section>
  )
}

function HistoryItem({ entry }: { entry: HistoryEntry }) {
  const archive = useArchive()
  const linked = useSyncLinked()
  const navigate = useNavigate()
  const { toast, confirm } = useFeedback()
  const [busy, setBusy] = useState(false)
  // いまの内容（なければ null）
  const current = useLiveQuery(async () => (await readAggregate(db, entry.key)) ?? null, [entry.key])
  const diff = current ? changedFields(entry.data, current) : null

  const restore = async () => {
    const ok = await confirm({
      title: `「${entry.title}」をこの内容に戻しますか？`,
      message: (
        <>
          <p>
            {current === null
              ? 'この記録はいまはありません（削除されています）。戻すと、この内容で記録が戻ります。'
              : 'いまの内容は「以前の内容」に残ります。'}
          </p>
          {linked && <p>同期しているほかの端末にも反映されます。</p>}
        </>
      ),
      confirmLabel: '戻す',
    })
    if (!ok) return
    setBusy(true)
    try {
      const result = await restoreFromHistory(db, entry.id)
      if (!result.ok) {
        toast({ message: result.reason, tone: 'error' })
        return
      }
      const path = pathOfKey(result.key)
      toast({ message: `「${entry.title}」を以前の内容に戻しました`, action: path ? { label: '開く', onClick: () => navigate(path) } : undefined })
    } catch (e) {
      toast({ message: `戻せませんでした：${(e as Error).message}`, tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    const ok = await confirm({
      title: 'この内容を削除しますか？',
      message: '削除すると、この内容には戻せなくなります。いまの記録は変わりません。',
      confirmLabel: '削除',
      danger: true,
    })
    if (ok) await deleteHistoryEntries(db, [entry.id])
  }

  return (
    <li className={s.entry}>
      <p className={s.entryTitle}>
        <span className={s.kind}>{KIND_LABEL[entry.kind]}</span>
        <span>{entry.title}</span>
      </p>
      <p className={s.meta}>
        {formatSyncTime(entry.savedAt)}・{REASON_LABEL[entry.reason]}
      </p>
      {current !== undefined && (
        <p className={s.note}>
          {current === null
            ? 'この記録はいまは削除されています。'
            : diff && diff.length
              ? `いまの内容と違う項目：${diff.join('・')}`
              : 'いまの内容と同じです。'}
        </p>
      )}
      <details className={s.details}>
        <summary>この内容を見る</summary>
        <dl className={s.summary}>
          {describeAggregate(entry.data, archive).map(([label, value]) => (
            <div key={label} style={{ display: 'contents' }}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </details>
      <div className={s.actions}>
        <button type="button" className={`${f.button} ${f.small}`} disabled={busy || current === undefined} onClick={restore}>
          この内容に戻す
        </button>
        <button type="button" className={`${f.ghost} ${f.small}`} disabled={busy} onClick={remove}>
          削除
        </button>
      </div>
    </li>
  )
}
