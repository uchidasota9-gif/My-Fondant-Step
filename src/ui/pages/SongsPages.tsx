/** 曲の一覧と詳細（曲から思い出を作る導線を含む） */
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { db } from '../../db/db'
import { deleteMusic, linkMusic, saveMusic, setOwnerPhotos, unlinkMusic } from '../../db/repo'
import { dateInterval, formatFuzzyDate } from '../../domain/fuzzyDate'
import { normalizeText } from '../../domain/search'
import type { Music } from '../../domain/types'
import { useFeedback } from '../components/Feedback'
import { Icon } from '../components/Icon'
import { Artwork } from '../components/Media'
import { MemoryListItem } from '../components/MemoryListItem'
import { PageHeader } from '../components/PageHeader'
import { MemoryPicker } from '../components/Pickers'
import { PhotoEditor } from '../components/Photos'
import { Sheet } from '../components/Sheet'
import { SongPicker } from '../components/SongPicker'
import { type Archive, useArchive } from '../state/archive'
import f from '../styles/forms.module.css'
import d from './DetailPage.module.css'
import s from './ListPage.module.css'

type Sort = 'recent' | 'artist' | 'memories'

function firstListened(archive: Archive, musicId: string) {
  const dates = (archive.linksByMusic.get(musicId) ?? []).map((l) => l.listenedFrom).filter((x) => x !== null)
  if (!dates.length) return null
  return dates.sort((a, b) => dateInterval(a)[0] - dateInterval(b)[0])[0]
}

export function SongsPage() {
  const archive = useArchive()
  const navigate = useNavigate()
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<Sort>('recent')
  const [picker, setPicker] = useState(false)
  if (!archive) return <p className={s.loading}>読み込んでいます…</p>
  const tokens = normalizeText(q).split(' ').filter(Boolean)
  const count = (m: Music) => archive.linksByMusic.get(m.id)?.length ?? 0
  const list = archive.snapshot.music
    .filter((m) => tokens.every((t) => normalizeText(`${m.title} ${m.artist} ${m.album}`).includes(t)))
    .sort((a, b) =>
      sort === 'artist'
        ? a.artist.localeCompare(b.artist, 'ja') || a.title.localeCompare(b.title, 'ja')
        : sort === 'memories'
          ? count(b) - count(a)
          : a.createdAt < b.createdAt
            ? 1
            : -1,
    )
  return (
    <div className={s.page}>
      <div className={s.head}>
        <h1 className={s.title}>曲</h1>
        <button type="button" className={`${f.primary} ${f.small}`} onClick={() => setPicker(true)}>
          <Icon name="plus" size={16} />
          曲を登録
        </button>
      </div>
      <p className={s.lead}>曲を検索して登録し、その曲にまつわる思い出を記録できます。</p>
      {archive.snapshot.music.length > 0 && (
        <div className={s.controls}>
          <input className={f.input} type="search" placeholder="曲名・アーティストで絞り込む" aria-label="曲を絞り込む" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className={f.segmented} role="group" aria-label="並べ替え">
            {(
              [
                ['recent', '新しい順'],
                ['artist', 'アーティスト'],
                ['memories', '思い出の数'],
              ] as const
            ).map(([id, label]) => (
              <button key={id} type="button" aria-pressed={sort === id} onClick={() => setSort(id)}>
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
      {archive.snapshot.music.length === 0 ? (
        <p className={s.empty}>まだ曲が登録されていません。「曲を登録」から検索するか、手入力で追加できます。</p>
      ) : (
        <ul className={s.list}>
          {list.map((m) => {
            const first = firstListened(archive, m.id)
            return (
              <li key={m.id}>
                <Link to={`/songs/${m.id}`} className={s.row}>
                  <Artwork music={m} size={48} />
                  <span className={s.rowText}>
                    <span className={s.rowTitle}>{m.title}</span>
                    <span className={s.rowSub}>{m.artist || 'アーティスト不明'}</span>
                    <span className={s.rowMeta}>
                      思い出 {count(m)}件{first && `　初めて聴いた時期 ${formatFuzzyDate(first)}`}
                    </span>
                  </span>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
      <SongPicker
        open={picker}
        onClose={() => setPicker(false)}
        title="曲を登録"
        onPick={(id) => {
          setPicker(false)
          navigate(`/songs/${id}`)
        }}
      />
    </div>
  )
}

export function SongDetailPage() {
  const { id = '' } = useParams()
  const archive = useArchive()
  const navigate = useNavigate()
  const { toast, confirm } = useFeedback()
  const [picker, setPicker] = useState(false)
  const [editing, setEditing] = useState(false)
  if (!archive) return <p className={d.loading}>読み込んでいます…</p>
  const music = archive.musicById.get(id)
  if (!music) {
    return (
      <div>
        <PageHeader fallback="/songs" />
        <p className={d.loading}>この曲は見つかりません（削除された可能性があります）。</p>
      </div>
    )
  }
  const links = archive.linksByMusic.get(id) ?? []
  const linkByMemory = new Map(links.map((l) => [l.memoryId, l]))
  const memories = archive.layout.order.filter((mid) => linkByMemory.has(mid)).map((mid) => archive.memoryById.get(mid)!)
  const first = firstListened(archive, id)
  const year = music.releaseDate ? new Date(music.releaseDate).getFullYear() : null

  const remove = async () => {
    // この曲だけが関連付けられている思い出は「曲未設定」になる
    const onlySong = links.filter((l) => (archive.songsByMemory.get(l.memoryId)?.length ?? 0) <= 1).length
    const ok = await confirm({
      title: `「${music.title}」を削除しますか？`,
      message: (
        <>
          <p>この曲と思い出{links.length}件との関連付けも解除されます。思い出そのものは削除されません。</p>
          {onlySong > 0 && (
            <p>
              このうち{onlySong}件は、ほかに曲がないため「曲未設定」になります。編集するときに別の曲を選んでください。
            </p>
          )}
        </>
      ),
      confirmLabel: '削除する',
      danger: true,
    })
    if (!ok) return
    await deleteMusic(db, id)
    toast({ message: '曲を削除しました' })
    navigate('/songs', { replace: true })
  }

  return (
    <article>
      <PageHeader fallback="/songs" actions={<button type="button" className={`${f.button} ${f.small}`} onClick={() => setEditing(true)}>編集</button>} />
      <div className={d.content}>
        <div className={d.hero}>
          <Artwork music={music} size={120} />
          <div className={d.heroText}>
            <h1 className={d.heroTitle}>{music.title}</h1>
            <p className={d.heroSub}>{music.artist || 'アーティスト不明'}</p>
            <p className={d.heroMeta}>{[music.album, year && `${year}年`].filter(Boolean).join('　')}</p>
          </div>
        </div>
        {first && <p className={d.listen}>初めて聴いた時期：{formatFuzzyDate(first)}</p>}
        {music.trackViewUrl && (
          <p style={{ margin: '8px 0' }}>
            <a href={music.trackViewUrl} target="_blank" rel="noopener noreferrer" className={`${f.ghost} ${f.small}`} style={{ paddingLeft: 0 }}>
              Apple Music で開く
              <Icon name="external" size={14} />
            </a>
          </p>
        )}
        <div className={d.actions}>
          <Link to={`/memory/new?music=${id}`} className={`${f.primary} ${f.small}`}>
            この曲の思い出を記録
          </Link>
          <button type="button" className={`${f.button} ${f.small}`} onClick={() => setPicker(true)}>
            既存の思い出に追加
          </button>
        </div>

        <section className={d.section}>
          <h2 className={d.sectionTitle}>この曲の思い出（{memories.length}）</h2>
          {memories.length === 0 ? (
            <p className={d.none}>まだ思い出がありません。</p>
          ) : (
            <ul className={d.list}>
              {memories.map((m) => {
                const link = linkByMemory.get(m.id)!
                return (
                  <MemoryListItem
                    key={m.id}
                    memory={m}
                    extra={
                      <span style={{ fontSize: 11.5, color: 'var(--accent)' }}>
                        {link.listenedFrom ? `聴き始めた日：${formatFuzzyDate(link.listenedFrom)}` : '聴き始めた日：未記録'}
                      </span>
                    }
                    trailing={
                      <button
                        type="button"
                        className={`${f.ghost} ${f.small}`}
                        onClick={async () => {
                          if ((archive.songsByMemory.get(m.id)?.length ?? 0) <= 1) {
                            toast({
                              message: '思い出には曲が1曲以上必要です。思い出に別の曲を追加してから解除してください',
                              tone: 'error',
                            })
                            return
                          }
                          await unlinkMusic(db, link.id)
                          toast({
                            message: '関連付けを解除しました（思い出は残っています）',
                            action: { label: '元に戻す', onClick: () => linkMusic(db, m.id, id, link.listenedFrom) },
                          })
                        }}
                      >
                        解除
                      </button>
                    }
                  />
                )
              })}
            </ul>
          )}
        </section>
        <div className={d.dangerZone}>
          <button type="button" className={f.danger} onClick={remove}>
            この曲を削除
          </button>
        </div>
      </div>

      <MemoryPicker
        open={picker}
        onClose={() => setPicker(false)}
        title="この曲を追加する思い出"
        multiple
        excludeIds={memories.map((m) => m.id)}
        onPick={async (ids) => {
          for (const mid of ids) await linkMusic(db, mid, id)
          toast({ message: `${ids.length}件の思い出に追加しました` })
        }}
      />
      {editing && <SongEditSheet music={music} onClose={() => setEditing(false)} />}
    </article>
  )
}

function SongEditSheet({ music, onClose }: { music: Music; onClose: () => void }) {
  const archive = useArchive()
  const { toast } = useFeedback()
  const [title, setTitle] = useState(music.title)
  const [artist, setArtist] = useState(music.artist)
  const [album, setAlbum] = useState(music.album)
  const own = (archive?.photosByOwner.get(music.id) ?? []).filter((p) => p.ownerType === 'music').map((p) => p.id)
  const save = async () => {
    if (!title.trim()) return
    await saveMusic(db, { ...music, title, artist, album }, music.id)
    toast({ message: '曲の情報を保存しました' })
    onClose()
  }
  return (
    <Sheet
      open
      onClose={onClose}
      title="曲の情報"
      footer={
        <button type="button" className={f.primary} onClick={save} disabled={!title.trim()}>
          保存する
        </button>
      }
    >
      <label className={f.field}>
        <span className={f.label}>
          曲名 <span className={f.required}>必須</span>
        </span>
        <input className={f.input} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className={f.field}>
        <span className={f.label}>アーティスト</span>
        <input className={f.input} value={artist} onChange={(e) => setArtist(e.target.value)} />
      </label>
      <label className={f.field}>
        <span className={f.label}>アルバム</span>
        <input className={f.input} value={album} onChange={(e) => setAlbum(e.target.value)} />
      </label>
      <div className={f.field}>
        <span className={f.label}>自分で設定するジャケット画像</span>
        <p className={f.hint}>設定すると Apple の画像の代わりに表示され、端末とバックアップに保存されます。</p>
        <PhotoEditor
          photoIds={own}
          coverPhotoId={null}
          allowCover={false}
          max={1}
          ownerType="music"
          ownerId={music.id}
          onChange={(ids) => setOwnerPhotos(db, 'music', music.id, ids)}
          onAdd={(ids) => setOwnerPhotos(db, 'music', music.id, ids.slice(-1))}
        />
      </div>
    </Sheet>
  )
}
