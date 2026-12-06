/**
 * 思い出の作成・編集。
 * - 新しく記録するときは「タイトル・日付・曲」だけを入力する（その他は保存後に「編集」で追加）
 * - 曲は記録・編集のどちらでも1曲以上必須
 * 入力内容は自動で下書き保存され、途中で画面を離れても失われない。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router'
import { db } from '../../db/db'
import { discardDraft, getDraft, type MemoryInput, saveGroup, saveMemory } from '../../db/repo'
import { formatFuzzyDate, type FuzzyDate, validateFuzzyDate } from '../../domain/fuzzyDate'
import type { Grade } from '../../domain/grade'
import { relationsBrokenByDateChange } from '../../domain/layout'
import { mergeSituationIntoBody } from '../../domain/migrations'
import { releaseDatePoint } from '../../domain/releaseDate'
import { normalizeText } from '../../domain/search'
import type { Memory } from '../../domain/types'
import { useFeedback } from '../components/Feedback'
import { defaultDate, FuzzyDateInput } from '../components/FuzzyDateInput'
import { Icon } from '../components/Icon'
import { GradePicker, TagInput } from '../components/Inputs'
import { Artwork } from '../components/Media'
import { PageHeader } from '../components/PageHeader'
import { PhotoEditor } from '../components/Photos'
import { useDraftAutosave } from '../hooks/draft'
import { SongPicker } from '../components/SongPicker'
import { type Archive, useArchive } from '../state/archive'
import { requestPersist } from '../state/persist'
import f from '../styles/forms.module.css'
import s from './EditPage.module.css'

interface FormState {
  title: string
  body: string
  date: FuzzyDate
  grade: Grade | null
  age: string
  affiliations: string[]
  place: string
  songs: { musicId: string; listenedFrom: FuzzyDate | null }[]
  groupIds: string[]
  photoIds: string[]
  coverPhotoId: string | null
}

function fromMemory(archive: Archive, m: Memory): FormState {
  return {
    title: m.title,
    body: m.body,
    date: m.date,
    grade: m.grade,
    age: m.age,
    affiliations: m.affiliations,
    place: m.place,
    songs: (archive.songsByMemory.get(m.id) ?? []).map((l) => ({ musicId: l.musicId, listenedFrom: l.listenedFrom })),
    groupIds: (archive.groupLinksByMemory.get(m.id) ?? []).map((l) => l.groupId),
    photoIds: (archive.photosByOwner.get(m.id) ?? []).filter((p) => p.ownerType === 'memory').map((p) => p.id),
    coverPhotoId: m.coverPhotoId,
  }
}

function emptyForm(musicId: string | null): FormState {
  return {
    title: '',
    body: '',
    date: defaultDate(),
    grade: null,
    age: '',
    affiliations: [],
    place: '',
    songs: musicId ? [{ musicId, listenedFrom: null }] : [],
    groupIds: [],
    photoIds: [],
    coverPhotoId: null,
  }
}

export function MemoryEditPage() {
  const { id } = useParams()
  const [params] = useSearchParams()
  const presetMusic = params.get('music')
  const archive = useArchive()
  const navigate = useNavigate()
  const { toast, confirm } = useFeedback()
  const isNew = !id
  const draftId = id ? `memory:edit:${id}` : 'memory:new'
  const [form, setForm] = useState<FormState | null>(null)
  const [savedDraft, setSavedDraft] = useState<{ payload: FormState; updatedAt: string } | null>(null)
  const [dirty, setDirty] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [songPicker, setSongPicker] = useState(false)
  const [openListen, setOpenListen] = useState<string | null>(null)
  const [newGroup, setNewGroup] = useState('')
  const initialized = useRef(false)
  const memory = id ? archive?.memoryById.get(id) : undefined

  // 初期化：下書きがあれば「続きから／破棄」を選んでもらう
  useEffect(() => {
    if (!archive || initialized.current) return
    if (id && !memory) return
    initialized.current = true
    getDraft(db, draftId).then((draft) => {
      if (draft) setSavedDraft({ payload: draft.payload as FormState, updatedAt: draft.updatedAt })
      else setForm(id && memory ? fromMemory(archive, memory) : emptyForm(presetMusic))
    })
  }, [archive, id, memory, draftId, presetMusic])

  // 下書きの自動保存（画面を離れるときは待たずに保存）
  const autosave = useDraftAutosave({
    draftId,
    kind: 'memory',
    value: form,
    dirty,
    onError: () => toast({ message: '下書きを保存できませんでした。端末の空き容量を確認してください', tone: 'error' }),
  })
  const stopAutosave = autosave.stop

  const suggestions = useMemo(() => {
    const aff = new Map<string, string>()
    const places = new Map<string, string>()
    for (const m of archive?.snapshot.memories ?? []) {
      for (const a of m.affiliations) aff.set(normalizeText(a), a)
      if (m.place.trim()) places.set(normalizeText(m.place), m.place.trim())
    }
    return { affiliations: [...aff.values()], places: [...places.values()] }
  }, [archive])

  if (!archive) return <p className={s.loading}>読み込んでいます…</p>
  if (id && !memory) {
    return (
      <div>
        <PageHeader />
        <p className={s.loading}>この思い出は見つかりません（削除された可能性があります）。</p>
      </div>
    )
  }

  if (savedDraft && !form) {
    const when = new Date(savedDraft.updatedAt).toLocaleString('ja-JP', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
    return (
      <div>
        <PageHeader title={isNew ? '思い出を記録' : '思い出を編集'} />
        <div className={s.draftAsk}>
          <h1 className={s.draftTitle}>入力途中の内容があります</h1>
          <p className={s.draftText}>
            {when} に自動保存した「{savedDraft.payload.title || '（タイトル未入力）'}」の入力内容が残っています。
          </p>
          <div className={s.draftActions}>
            <button
              type="button"
              className={f.primary}
              onClick={() => {
                const photoIds = new Set(archive.snapshot.photos.map((p) => p.id))
                const { situation, ...draft } = savedDraft.payload as FormState & { situation?: unknown }
                // 下書きの後で削除された曲・グループ・写真は外す。廃止した「当時の状況」は文章へ移す
                const payload: FormState = {
                  ...draft,
                  body: mergeSituationIntoBody(draft.body ?? '', situation),
                  songs: draft.songs.filter((x) => archive.musicById.has(x.musicId)),
                  groupIds: draft.groupIds.filter((g) => archive.groupById.has(g)),
                  photoIds: draft.photoIds.filter((p) => photoIds.has(p)),
                }
                const needsSong = presetMusic && !payload.songs.some((x) => x.musicId === presetMusic)
                setForm(
                  needsSong
                    ? { ...payload, songs: [...payload.songs, { musicId: presetMusic, listenedFrom: null }] }
                    : payload,
                )
                setDirty(true)
              }}
            >
              続きから入力する
            </button>
            <button
              type="button"
              className={f.button}
              onClick={async () => {
                await discardDraft(db, draftId)
                setForm(id && memory ? fromMemory(archive, memory) : emptyForm(presetMusic))
                setSavedDraft(null)
              }}
            >
              破棄して最初から
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (!form) return <p className={s.loading}>読み込んでいます…</p>

  const update = (patch: Partial<FormState>) => {
    setForm((cur) => (cur ? { ...cur, ...patch } : cur))
    setDirty(true)
  }
  const releaseOptions = form.songs.flatMap((song) => {
    const music = archive.musicById.get(song.musicId)
    const point = releaseDatePoint(music?.releaseDate)
    return music && point ? [{ musicId: music.id, title: music.title, point }] : []
  })
  const updateSong = (musicId: string, patch: Partial<FormState['songs'][number]>) =>
    update({ songs: form.songs.map((x) => (x.musicId === musicId ? { ...x, ...patch } : x)) })
  const moveSong = (index: number, delta: number) => {
    const next = [...form.songs]
    const [item] = next.splice(index, 1)
    next.splice(index + delta, 0, item)
    update({ songs: next })
  }

  const validate = (): Record<string, string> => {
    const e: Record<string, string> = {}
    if (!form.title.trim()) e.title = 'タイトルを入力してください'
    const dateError = validateFuzzyDate(form.date)
    if (dateError) e.date = dateError
    if (!form.songs.some((x) => archive.musicById.has(x.musicId))) e.songs = '曲を1曲以上追加してください'
    for (const song of form.songs) {
      const err = song.listenedFrom && validateFuzzyDate(song.listenedFrom)
      if (err) e[`listen-${song.musicId}`] = `聴き始めた日：${err}`
    }
    return e
  }

  const submit = async () => {
    const e = validate()
    setErrors(e)
    if (Object.keys(e).length) {
      toast({ message: Object.values(e)[0], tone: 'error' })
      document.querySelector('[data-error]')?.scrollIntoView({ block: 'center' })
      return
    }
    let removeRelationIds: string[] = []
    if (id && memory && JSON.stringify(memory.date) !== JSON.stringify(form.date)) {
      const broken = relationsBrokenByDateChange(archive.snapshot.memories, archive.snapshot.relations, id, form.date)
      if (broken.length) {
        const ok = await confirm({
          title: '前後関係の一部が成り立たなくなります',
          message: (
            <>
              <p>新しい日付では、次の指定が日付と矛盾します。保存すると、これらの関係は解除されます。</p>
              {broken.map((r) => {
                const other = archive.memoryById.get(r.aId === id ? r.bId : r.aId)
                return <p key={r.id}>・「{other?.title}」との関係</p>
              })}
            </>
          ),
          confirmLabel: '解除して保存',
        })
        if (!ok) return
        removeRelationIds = broken.map((r) => r.id)
      }
    }
    setSaving(true)
    stopAutosave()
    try {
      const input: MemoryInput = { ...form }
      const result = await saveMemory(db, input, { id, draftId, removeRelationIds })
      void requestPersist()
      toast({
        message: result.positionReset
          ? '保存しました。日付が変わったため、表示位置を自動に戻しました'
          : isNew
            ? '保存しました。文章や写真は「編集」から追加できます'
            : '保存しました',
      })
      navigate(`/memory/${result.id}`, { replace: true })
    } catch (err) {
      autosave.resume()
      toast({ message: `保存できませんでした：${(err as Error).message}`, tone: 'error' })
    } finally {
      setSaving(false)
    }
  }

  const discard = async () => {
    const ok = await confirm({
      title: id ? '編集を破棄しますか？' : '入力内容を破棄しますか？',
      message: id ? '保存済みの内容は変わりません。' : '入力した内容と追加した写真が削除されます。',
      confirmLabel: '破棄する',
      danger: true,
    })
    if (!ok) return
    stopAutosave()
    await discardDraft(db, draftId)
    navigate(id ? `/memory/${id}` : '/', { replace: true })
  }

  const createGroup = async () => {
    const name = newGroup.trim()
    if (!name) return
    // 続けて入力できるよう、保存の完了を待たずに入力欄を空にする
    setNewGroup('')
    const existing = archive.snapshot.groups.find((g) => normalizeText(g.name) === normalizeText(name))
    try {
      const groupId =
        existing?.id ?? (await saveGroup(db, { name, description: '', date: null, frameMode: 'auto', photoIds: [] }))
      setForm((cur) =>
        cur && !cur.groupIds.includes(groupId) ? { ...cur, groupIds: [...cur.groupIds, groupId] } : cur,
      )
      setDirty(true)
    } catch (err) {
      setNewGroup(name)
      toast({ message: `グループを作成できませんでした：${(err as Error).message}`, tone: 'error' })
    }
  }

  return (
    <div>
      <PageHeader title={isNew ? '思い出を記録' : '思い出を編集'} fallback={id ? `/memory/${id}` : '/'} />
      <form
        className={s.form}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <p className={s.autosave}>入力内容は自動で下書き保存されます。</p>

        <label className={f.field} data-error={errors.title ? '' : undefined}>
          <span className={f.label}>
            タイトル <span className={f.required}>必須</span>
          </span>
          <input
            className={`${f.input} ${f.titleInput}`}
            value={form.title}
            onChange={(e) => update({ title: e.target.value })}
            placeholder="例：入学式の帰り道"
            maxLength={200}
          />
          {errors.title && <span className={f.error}>{errors.title}</span>}
        </label>

        <div className={f.field} data-error={errors.date ? '' : undefined}>
          <span className={f.label}>
            日付・時期 <span className={f.required}>必須</span>
          </span>
          <FuzzyDateInput value={form.date} onChange={(date) => update({ date })} />
          {/* 曲のリリース日を入力欄に入れるだけ（確定は「保存」を押したとき） */}
          {releaseOptions.length > 0 && (
            <div className={s.release}>
              <span className={s.releaseLabel}>リリース日で入れる</span>
              <div className={f.chips}>
                {releaseOptions.map((o) => (
                  <button
                    key={o.musicId}
                    type="button"
                    className={f.chip}
                    onClick={() => {
                      update({ date: { start: o.point } })
                      toast({ message: `「${o.title}」のリリース日を入れました。確認・修正してから保存してください` })
                    }}
                  >
                    {o.title}（{formatFuzzyDate({ start: o.point })}）
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <section className={f.section} data-error={errors.songs ? '' : undefined}>
          <h2 className={f.sectionTitle}>
            <span>
              曲 <span className={f.required}>必須</span>
            </span>
          </h2>
          {form.songs.length > 0 && (
            <ul className={s.songs}>
              {form.songs.map((song, i) => {
                const music = archive.musicById.get(song.musicId)
                const listenError = errors[`listen-${song.musicId}`]
                return (
                  <li key={song.musicId} className={s.song} data-error={listenError ? '' : undefined}>
                    <div className={s.songRow}>
                      <Artwork music={music} size={40} />
                      <span className={s.songText}>
                        <span className={s.songTitle}>
                          {music?.title ?? '（削除された曲）'}
                          {i === 0 && form.songs.length > 1 && <span className={s.main}>代表曲</span>}
                        </span>
                        <span className={s.songArtist}>{music?.artist}</span>
                      </span>
                      <span className={s.songTools}>
                        {i > 0 && (
                          <button type="button" onClick={() => moveSong(i, -1)} aria-label="上へ">
                            <Icon name="up" size={16} />
                          </button>
                        )}
                        {i < form.songs.length - 1 && (
                          <button type="button" onClick={() => moveSong(i, 1)} aria-label="下へ">
                            <Icon name="down" size={16} />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => update({ songs: form.songs.filter((x) => x.musicId !== song.musicId) })}
                          aria-label="この曲を外す"
                        >
                          <Icon name="close" size={16} />
                        </button>
                      </span>
                    </div>
                    {isNew ? null : openListen === song.musicId ? (
                      <div className={s.listen}>
                        <span className={f.label}>この曲を聴き始めた日</span>
                        <FuzzyDateInput
                          value={song.listenedFrom ?? form.date}
                          onChange={(listenedFrom) => updateSong(song.musicId, { listenedFrom })}
                          allowRange={false}
                          showPlacement={false}
                          label="聴き始めた日"
                        />
                        <div className={f.row} style={{ marginTop: 6 }}>
                          {releaseDatePoint(music?.releaseDate) && (
                            <button
                              type="button"
                              className={`${f.button} ${f.small}`}
                              style={{ flex: 'none' }}
                              onClick={() => {
                                updateSong(song.musicId, { listenedFrom: { start: releaseDatePoint(music?.releaseDate)! } })
                                toast({ message: 'リリース日を入れました。確認・修正してから保存してください' })
                              }}
                            >
                              リリース日を入れる
                            </button>
                          )}
                          <button
                            type="button"
                            className={`${f.ghost} ${f.small}`}
                            style={{ flex: 'none' }}
                            onClick={() => updateSong(song.musicId, { listenedFrom: null })}
                          >
                            指定しない
                          </button>
                          <button
                            type="button"
                            className={`${f.button} ${f.small}`}
                            style={{ flex: 'none' }}
                            onClick={() => setOpenListen(null)}
                          >
                            閉じる
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className={s.listenToggle}
                        onClick={() => {
                          if (!song.listenedFrom)
                            updateSong(song.musicId, {
                              listenedFrom: form.date.end ? { start: form.date.start } : form.date,
                            })
                          setOpenListen(song.musicId)
                        }}
                      >
                        {song.listenedFrom
                          ? `聴き始めた日：${formatListen(song.listenedFrom)}`
                          : '聴き始めた日を記録する'}
                      </button>
                    )}
                    {listenError && <span className={f.error}>{listenError}</span>}
                  </li>
                )
              })}
            </ul>
          )}
          <button type="button" className={`${f.button} ${f.small}`} onClick={() => setSongPicker(true)}>
            <Icon name="plus" size={16} />
            曲を追加
          </button>
          {errors.songs && (
            <p className={f.error} style={{ marginTop: 8 }}>
              {errors.songs}
            </p>
          )}
        </section>

        {isNew ? (
          <p className={s.later}>
            文章・写真・期間グループ・当時のこと（学年・年齢・所属・場所）は、保存したあと「編集」から追加できます。
          </p>
        ) : (
          <>
            <label className={f.field}>
              <span className={f.label}>文章</span>
              <textarea
                className={f.textarea}
                value={form.body}
                onChange={(e) => update({ body: e.target.value })}
                placeholder="そのとき何があったか、どんな気持ちだったか"
                rows={6}
              />
            </label>

            <section className={f.section}>
              <h2 className={f.sectionTitle}>写真</h2>
              <PhotoEditor
                photoIds={form.photoIds}
                coverPhotoId={form.coverPhotoId}
                onChange={(photoIds, coverPhotoId) => update({ photoIds, coverPhotoId })}
                onAdd={(ids) => {
                  setForm((cur) => (cur ? { ...cur, photoIds: [...cur.photoIds, ...ids] } : cur))
                  setDirty(true)
                }}
                ownerType="draft"
                ownerId={draftId}
              />
            </section>

            <section className={f.section}>
              <h2 className={f.sectionTitle}>期間グループ</h2>
              <p className={f.hint} style={{ marginBottom: 10 }}>
                日付が離れていても、同じ時期のまとまりとして整理できます。複数選べます。
              </p>
              {archive.snapshot.groups.length > 0 && (
                <div className={f.chips} style={{ marginBottom: 10 }}>
                  {archive.snapshot.groups.map((g) => {
                    const on = form.groupIds.includes(g.id)
                    return (
                      <button
                        key={g.id}
                        type="button"
                        className={f.chip}
                        aria-pressed={on}
                        onClick={() =>
                          update({ groupIds: on ? form.groupIds.filter((x) => x !== g.id) : [...form.groupIds, g.id] })
                        }
                      >
                        {g.name}
                      </button>
                    )
                  })}
                </div>
              )}
              <div className={f.row}>
                <input
                  className={f.input}
                  placeholder="新しいグループ名（例：高校時代）"
                  aria-label="新しいグループ名"
                  value={newGroup}
                  onChange={(e) => setNewGroup(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      createGroup()
                    }
                  }}
                />
                <button
                  type="button"
                  className={`${f.button} ${f.small}`}
                  style={{ flex: 'none' }}
                  onClick={createGroup}
                  disabled={!newGroup.trim()}
                >
                  作成して追加
                </button>
              </div>
            </section>

            <section className={f.section}>
              <h2 className={f.sectionTitle}>当時のこと</h2>
              <div className={f.field}>
                <span className={f.label}>学年・立場</span>
                <GradePicker value={form.grade} onChange={(grade) => update({ grade })} />
              </div>
              <label className={f.field}>
                <span className={f.label}>年齢</span>
                <input
                  className={f.input}
                  value={form.age}
                  onChange={(e) => update({ age: e.target.value })}
                  placeholder="例：15、15〜16"
                  inputMode="text"
                  maxLength={20}
                />
              </label>
              <div className={f.field}>
                <span className={f.label}>所属（学校・部活動など）</span>
                <TagInput
                  values={form.affiliations}
                  onChange={(affiliations) => update({ affiliations })}
                  suggestions={suggestions.affiliations}
                  placeholder="例：○○高校、吹奏楽部"
                  label="所属を追加"
                />
              </div>
              <label className={f.field}>
                <span className={f.label}>場所</span>
                <input
                  className={f.input}
                  list="place-suggestions"
                  value={form.place}
                  onChange={(e) => update({ place: e.target.value })}
                  placeholder="例：地元の駅前"
                />
                <datalist id="place-suggestions">
                  {suggestions.places.map((p) => (
                    <option key={p} value={p} />
                  ))}
                </datalist>
              </label>
            </section>
          </>
        )}

        <div className={s.footer}>
          <button type="button" className={f.ghost} onClick={discard}>
            {id ? '編集を破棄' : '下書きを破棄'}
          </button>
          <button type="submit" className={f.primary} disabled={saving}>
            {saving ? '保存しています…' : '保存する'}
          </button>
        </div>
      </form>

      <SongPicker
        open={songPicker}
        onClose={() => setSongPicker(false)}
        excludeIds={form.songs.map((x) => x.musicId)}
        onPick={(musicId) => {
          setSongPicker(false)
          if (!form.songs.some((x) => x.musicId === musicId))
            update({ songs: [...form.songs, { musicId, listenedFrom: null }] })
        }}
      />
    </div>
  )
}

function formatListen(d: FuzzyDate): string {
  return validateFuzzyDate(d) ? '（日付を確認してください）' : formatFuzzyDate(d)
}
