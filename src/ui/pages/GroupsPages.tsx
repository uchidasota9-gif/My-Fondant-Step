/** 期間グループの一覧・詳細・作成と編集 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { db } from '../../db/db'
import {
  addGroupMembers,
  deleteGroup,
  discardDraft,
  EditChangedError,
  editInputHash,
  getDraft,
  readGroupInput,
  removeGroupMember,
  saveGroup,
} from '../../db/repo'
import { formatFuzzyDate, type FuzzyDate, validateFuzzyDate } from '../../domain/fuzzyDate'
import type { FrameMode } from '../../domain/types'
import { useFeedback } from '../components/Feedback'
import { defaultDate, FuzzyDateInput } from '../components/FuzzyDateInput'
import { Icon } from '../components/Icon'
import { PhotoThumb } from '../components/Media'
import { MemoryListItem } from '../components/MemoryListItem'
import { PageHeader } from '../components/PageHeader'
import { MemoryPicker } from '../components/Pickers'
import { PhotoEditor } from '../components/Photos'
import { useDraftAutosave } from '../hooks/draft'
import { useEditCheck } from '../hooks/editGuard'
import { currentIn, useShowList, useSplitView } from '../layout/splitView'
import { useArchive } from '../state/archive'
import { useDeletedToast } from '../hooks/undoDelete'
import { deletionNote, useSyncLinked } from '../state/sync'
import f from '../styles/forms.module.css'
import d from './DetailPage.module.css'
import e from './EditPage.module.css'
import s from './ListPage.module.css'

const FRAME_LABEL: Record<FrameMode, string> = {
  prefer: '枠を優先',
  auto: '自動',
  label: 'ラベルのみ',
}

const FRAME_HELP: Record<FrameMode, string> = {
  prefer: '連続する記録を、他のグループより優先して枠で囲みます',
  auto: '枠が重なりすぎない範囲で、連続する記録を枠で囲みます',
  label: '枠は描かず、カードに小さなラベルだけを表示します',
}

export function GroupsPage() {
  const archive = useArchive()
  const view = useSplitView()
  if (!archive) return <p className={s.loading}>読み込んでいます…</p>
  const groups = [...archive.snapshot.groups].sort((a, b) => {
    const first = (gid: string) => {
      const set = new Set((archive.membersByGroup.get(gid) ?? []).map((l) => l.memoryId))
      const idx = archive.layout.order.findIndex((id) => set.has(id))
      return idx === -1 ? Infinity : idx
    }
    return first(a.id) - first(b.id)
  })
  return (
    <div className={s.page}>
      <div className={s.head}>
        <h1 className={s.title}>期間グループ</h1>
        <Link to="/groups/new" className={`${f.primary} ${f.small}`}>
          <Icon name="plus" size={16} />
          作成
        </Link>
      </div>
      <p className={s.lead}>「高校時代」「部活」など、日付の近さとは別の、自分にとっての時期のまとまりです。</p>
      {groups.length === 0 ? (
        <p className={s.empty}>まだグループがありません。思い出の入力画面からも作成できます。</p>
      ) : (
        <ul className={s.list}>
          {groups.map((g) => {
            const count = archive.membersByGroup.get(g.id)?.length ?? 0
            const cover = g.coverPhotoId ? archive.snapshot.photos.find((p) => p.id === g.coverPhotoId) : null
            return (
              <li key={g.id}>
                <Link to={`/groups/${g.id}`} className={s.row} aria-current={currentIn(view, `/groups/${g.id}`)}>
                  {cover ? <PhotoThumb photo={cover} size={56} /> : <span className={s.groupThumb}>{g.name.slice(0, 1)}</span>}
                  <span className={s.rowText}>
                    <span className={s.rowTitle}>{g.name}</span>
                    {g.description && <span className={s.rowSub}>{g.description}</span>}
                    <span className={s.rowMeta}>
                      {[g.date && formatFuzzyDate(g.date), `思い出 ${count}件`, FRAME_LABEL[g.frameMode]].filter(Boolean).join('　')}
                    </span>
                  </span>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export function GroupDetailPage() {
  const { id = '' } = useParams()
  const archive = useArchive()
  const navigate = useNavigate()
  const { toast, confirm } = useFeedback()
  const linked = useSyncLinked()
  const deletedToast = useDeletedToast()
  const [picker, setPicker] = useState(false)
  const view = useSplitView()
  const showList = useShowList()
  if (!archive) return <p className={d.loading}>読み込んでいます…</p>
  const group = archive.groupById.get(id)
  if (!group) {
    return (
      <div>
        <PageHeader fallback="/groups" />
        <p className={d.loading}>このグループは見つかりません（削除された可能性があります）。</p>
      </div>
    )
  }
  const memberIds = new Set((archive.membersByGroup.get(id) ?? []).map((l) => l.memoryId))
  const members = archive.layout.order.filter((mid) => memberIds.has(mid)).map((mid) => archive.memoryById.get(mid)!)
  const cover = group.coverPhotoId ? archive.snapshot.photos.find((p) => p.id === group.coverPhotoId) : null

  const remove = async () => {
    const ok = await confirm({
      title: `「${group.name}」を削除しますか？`,
      message: (
        <>
          <p>グループと写真が削除されます。所属していた思い出{members.length}件は削除されません。</p>
          <p>{deletionNote(linked)}</p>
        </>
      ),
      confirmLabel: '削除する',
      danger: true,
    })
    if (!ok) return
    const trashId = await deleteGroup(db, id)
    deletedToast('グループを削除しました', trashId)
    navigate('/groups', { replace: true })
  }

  return (
    <article>
      <PageHeader
        fallback="/groups"
        actions={
          <Link to={`/groups/${id}/edit`} className={`${f.button} ${f.small}`}>
            編集
          </Link>
        }
      />
      <div className={d.content}>
        {cover && <PhotoThumb photo={cover} variant="full" className={d.groupCover} />}
        {group.date && <p className={d.date}>{formatFuzzyDate(group.date)}</p>}
        <h1 className={d.title}>{group.name}</h1>
        {group.description && <div className={d.body}>{group.description}</div>}
        <p className={d.heroMeta}>タイムラインでの表示：{FRAME_LABEL[group.frameMode]}</p>
        <div className={d.actions}>
          <Link
            to={`/?group=${id}${members[0] ? `&focus=${members[0].id}` : ''}`}
            className={`${f.primary} ${f.small}`}
            onClick={(e) => {
              // PC の画面では、このグループを右側に開いたまま、中央に強調表示の年表を出す
              if (!view.wide) return
              e.preventDefault()
              showList(`/?group=${id}${members[0] ? `&focus=${members[0].id}` : ''}`)
            }}
          >
            タイムラインで見る
          </Link>
          <button type="button" className={`${f.button} ${f.small}`} onClick={() => setPicker(true)}>
            思い出を追加
          </button>
        </div>
        <section className={d.section}>
          <h2 className={d.sectionTitle}>思い出（{members.length}）</h2>
          {members.length === 0 ? (
            <p className={d.none}>まだ思い出がありません。</p>
          ) : (
            <ul className={d.list}>
              {members.map((m) => (
                <MemoryListItem
                  key={m.id}
                  memory={m}
                  trailing={
                    <button
                      type="button"
                      className={`${f.ghost} ${f.small}`}
                      onClick={async () => {
                        await removeGroupMember(db, id, m.id)
                        toast({
                          message: 'グループから外しました（思い出は残っています）',
                          action: { label: '元に戻す', onClick: () => addGroupMembers(db, id, [m.id]) },
                        })
                      }}
                    >
                      外す
                    </button>
                  }
                />
              ))}
            </ul>
          )}
        </section>
        <div className={d.dangerZone}>
          <button type="button" className={f.danger} onClick={remove}>
            このグループを削除
          </button>
        </div>
      </div>
      <MemoryPicker
        open={picker}
        onClose={() => setPicker(false)}
        title={`「${group.name}」に追加する思い出`}
        multiple
        excludeIds={[...memberIds]}
        onPick={async (ids) => {
          const added = await addGroupMembers(db, id, ids)
          toast({ message: `${added}件を追加しました` })
        }}
      />
    </article>
  )
}

interface GroupForm {
  name: string
  description: string
  date: FuzzyDate | null
  frameMode: FrameMode
  photoIds: string[]
}

/** 上書きの確認で比べる項目と、その名前 */
const GROUP_FIELD_LABELS: { [K in keyof GroupForm]: string } = {
  name: 'グループ名',
  description: '説明',
  date: '期間',
  frameMode: 'タイムラインでの表示',
  photoIds: '写真',
}

/** 下書きに一緒に残す、編集を始めたときの内容 */
type GroupDraft = GroupForm & { editBase?: GroupForm }

export function GroupEditPage() {
  const { id } = useParams()
  const archive = useArchive()
  const navigate = useNavigate()
  const { toast, confirm } = useFeedback()
  const draftId = id ? `group:edit:${id}` : 'group:new'
  const [form, setForm] = useState<GroupForm | null>(null)
  /** 編集を始めたときの内容（保存の前に、ほかの端末での変更と比べる） */
  const [base, setBase] = useState<GroupForm | null>(null)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const initialized = useRef(false)
  const group = id ? archive?.groupById.get(id) : undefined

  useEffect(() => {
    if (!archive || initialized.current || (id && !group)) return
    initialized.current = true
    const start: GroupForm = group
      ? { name: group.name, description: group.description, date: group.date, frameMode: group.frameMode, photoIds: group.coverPhotoId ? [group.coverPhotoId] : [] }
      : { name: '', description: '', date: null, frameMode: 'auto', photoIds: [] }
    getDraft(db, draftId).then((draft) => {
      if (draft) {
        const { editBase, ...payload } = draft.payload as GroupDraft
        const photoIds = new Set(archive.snapshot.photos.map((p) => p.id))
        setForm({ ...payload, photoIds: payload.photoIds.filter((p) => photoIds.has(p)) })
        // 下書きを作ったときの内容と比べる（以前の版の下書きにはないので、いまの内容と比べる）
        setBase(group ? (editBase ?? start) : null)
        setDirty(true)
        toast({ message: '入力途中の内容を復元しました' })
      } else {
        setForm(start)
        setBase(group ? start : null)
      }
    })
  }, [archive, id, group, draftId, toast])

  // 下書きの自動保存。編集を始めたときの内容も一緒に残す
  const draftValue = useMemo<GroupDraft | null>(() => (form ? { ...form, editBase: base ?? undefined } : null), [form, base])
  const autosave = useDraftAutosave({ draftId, kind: 'group', value: draftValue, dirty })
  const stopAutosave = autosave.stop
  const checkEdit = useEditCheck()

  if (!archive) return <p className={e.loading}>読み込んでいます…</p>
  if (id && !group) {
    return (
      <div>
        <PageHeader fallback="/groups" />
        <p className={e.loading}>このグループは見つかりません（削除された可能性があります。設定の「最近削除した記録」から戻せます）。</p>
      </div>
    )
  }
  if (!form) return <p className={e.loading}>読み込んでいます…</p>
  const update = (patch: Partial<GroupForm>) => {
    setForm((cur) => (cur ? { ...cur, ...patch } : cur))
    setDirty(true)
  }

  const submit = async (attempt = 0): Promise<void> => {
    if (!form.name.trim()) return setError('グループ名を入力してください')
    if (form.date) {
      const err = validateFuzzyDate(form.date)
      if (err) return setError(`期間：${err}`)
    }
    setError(null)
    // 編集を始めたあとに、ほかの端末（または別の画面）で変わっていないか比べる
    let input: GroupForm = form
    let guard: { expectHash?: string; overwrite?: boolean } = {}
    let mergedElsewhere = false
    if (id) {
      const current = await readGroupInput(db, id)
      if (!current) {
        toast({
          message: 'このグループは削除されています（設定の「最近削除した記録」から戻せます）。入力内容は下書きに残っています',
          tone: 'error',
        })
        return
      }
      if (base) {
        const photoIds = new Set(archive.snapshot.photos.map((p) => p.id))
        const checked = await checkEdit({
          what: 'グループ',
          base,
          current,
          mine: form,
          labels: GROUP_FIELD_LABELS,
          normalize: (x) => ({ ...x, photoIds: x.photoIds.filter((p) => photoIds.has(p)).slice(0, 1) }),
        })
        if (!checked) return
        input = checked.input
        guard = { expectHash: editInputHash(current), overwrite: checked.overwrite }
        mergedElsewhere = checked.mergedElsewhere
      }
    }
    setSaving(true)
    stopAutosave()
    try {
      const savedId = await saveGroup(db, input, { id, draftId, ...guard })
      toast({ message: mergedElsewhere ? '保存しました（ほかの端末での変更も合わせました）' : '保存しました' })
      navigate(`/groups/${savedId}`, { replace: true })
    } catch (err) {
      autosave.resume()
      if (err instanceof EditChangedError && attempt < 2) {
        // 比べたあとに変わった：もう一度比べ直す
        setSaving(false)
        return submit(attempt + 1)
      }
      toast({ message: `保存できませんでした：${(err as Error).message}`, tone: 'error' })
    } finally {
      setSaving(false)
    }
  }

  const discard = async () => {
    const ok = await confirm({ title: '入力内容を破棄しますか？', confirmLabel: '破棄する', danger: true })
    if (!ok) return
    stopAutosave()
    await discardDraft(db, draftId)
    navigate(id ? `/groups/${id}` : '/groups', { replace: true })
  }

  return (
    <div>
      <PageHeader title={id ? 'グループを編集' : 'グループを作成'} fallback="/groups" />
      <form
        className={e.form}
        onSubmit={(ev) => {
          ev.preventDefault()
          submit()
        }}
      >
        <label className={f.field}>
          <span className={f.label}>
            グループ名 <span className={f.required}>必須</span>
          </span>
          <input className={`${f.input} ${f.titleInput}`} value={form.name} onChange={(ev) => update({ name: ev.target.value })} placeholder="例：高校時代" maxLength={100} />
        </label>
        <label className={f.field}>
          <span className={f.label}>説明</span>
          <textarea className={f.textarea} value={form.description} onChange={(ev) => update({ description: ev.target.value })} rows={4} />
        </label>
        <div className={f.field}>
          <label className={f.check}>
            <input type="checkbox" checked={form.date !== null} onChange={(ev) => update({ date: ev.target.checked ? defaultDate() : null })} />
            期間を記録する（任意）
          </label>
          {form.date && <FuzzyDateInput value={form.date} onChange={(date) => update({ date })} showPlacement={false} />}
          <p className={f.hint}>グループの期間は参考情報です。思い出の日付や並び順には影響しません。</p>
        </div>
        <fieldset className={f.field} style={{ border: 'none', padding: 0, margin: '0 0 20px' }}>
          <legend className={f.label} style={{ marginBottom: 6 }}>
            タイムラインでの表示
          </legend>
          {(['prefer', 'auto', 'label'] as const).map((mode) => (
            <label key={mode} className={f.check} style={{ alignItems: 'flex-start', marginBottom: 6 }}>
              <input type="radio" name="frameMode" checked={form.frameMode === mode} onChange={() => update({ frameMode: mode })} />
              <span>
                {FRAME_LABEL[mode]}
                <span className={f.hint} style={{ display: 'block' }}>
                  {FRAME_HELP[mode]}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        <div className={f.field}>
          <span className={f.label}>グループ写真（任意）</span>
          <PhotoEditor
            photoIds={form.photoIds}
            coverPhotoId={null}
            allowCover={false}
            max={1}
            ownerType="draft"
            ownerId={draftId}
            onChange={(photoIds) => update({ photoIds })}
            onAdd={(ids) => {
              setForm((cur) => (cur ? { ...cur, photoIds: [...cur.photoIds, ...ids].slice(-1) } : cur))
              setDirty(true)
            }}
          />
        </div>
        {error && <p className={f.error}>{error}</p>}
        <div className={e.footer}>
          <button type="button" className={f.ghost} onClick={discard}>
            破棄
          </button>
          <button type="submit" className={f.primary} disabled={saving}>
            {saving ? '保存しています…' : '保存する'}
          </button>
        </div>
      </form>
    </div>
  )
}
