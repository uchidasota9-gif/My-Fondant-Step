/** 曲の一覧と詳細（曲から思い出を作る導線を含む） */
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { db } from '../../db/db'
import { deleteMusic, linkMusic, saveMusic, setOwnerPhotos, unlinkMusic } from '../../db/repo'
import { dateInterval, formatFuzzyDate, isSingleWinter } from '../../domain/fuzzyDate'
import { isRoughReleaseDate, releaseDatePoint, releaseDay } from '../../domain/releaseDate'
import { normalizeText } from '../../domain/search'
import { zoneOfKey } from '../../domain/timelineRows'
import type { Music } from '../../domain/types'
import { useFeedback } from '../components/Feedback'
import { Icon } from '../components/Icon'
import { Artwork, PhotoThumb } from '../components/Media'
import { PageHeader } from '../components/PageHeader'
import { MemoryPicker } from '../components/Pickers'
import { PhotoEditor } from '../components/Photos'
import { Sheet } from '../components/Sheet'
import { SongPicker } from '../components/SongPicker'
import { useArtworkColor } from '../hooks/artworkColor'
import { type Archive, coverPhotoOf, useArchive } from '../state/archive'
import f from '../styles/forms.module.css'
import d from './DetailPage.module.css'
import s from './ListPage.module.css'
import sd from './SongDetail.module.css'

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
        <div style={{ display: 'flex', gap: 6 }}>
          <Link to="/songs/import" className={`${f.button} ${f.small}`}>
            まとめて登録
          </Link>
          <button type="button" className={`${f.primary} ${f.small}`} onClick={() => setPicker(true)}>
            <Icon name="plus" size={16} />
            曲を登録
          </button>
        </div>
      </div>
      <p className={s.lead}>曲を検索して登録し、その曲にまつわる思い出を記録できます。「まとめて登録」では、プレイリストの曲を一度に登録できます。</p>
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
  const [manage, setManage] = useState(false)
  const color = useArtworkColor(archive?.musicById.get(id))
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
  const released = releaseDatePoint(music.releaseDate)
  const year = released ? released.y : null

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

  // 思い出を年（冬の帯）ごとにまとめた、この曲のミニ年表
  const sections: { key: string; label: string; numeral: boolean; items: typeof memories }[] = []
  for (const m of memories) {
    const item = archive.layout.items.get(m.id)
    const zone = item ? zoneOfKey(item.key) : null
    const key = zone ? `${zone.type}:${zone.year}` : 'none'
    let section = sections[sections.length - 1]
    if (!section || section.key !== key) {
      section = {
        key,
        label: !zone ? '' : zone.type === 'year' ? `${zone.year}` : `${zone.year}〜${String((zone.year + 1) % 100).padStart(2, '0')} 冬`,
        numeral: zone?.type === 'year',
        items: [],
      }
      sections.push(section)
    }
    section.items.push(m)
  }
  const firstYear = sections.find((x) => x.numeral)?.label
  const lastYear = [...sections].reverse().find((x) => x.numeral)?.label
  const span = firstYear && lastYear && firstYear !== lastYear ? `${firstYear}年〜${lastYear}年` : firstYear ? `${firstYear}年` : ''

  const unlink = async (memoryId: string) => {
    const link = linkByMemory.get(memoryId)
    if (!link) return
    if ((archive.songsByMemory.get(memoryId)?.length ?? 0) <= 1) {
      toast({ message: '思い出には曲が1曲以上必要です。思い出に別の曲を追加してから解除してください', tone: 'error' })
      return
    }
    await unlinkMusic(db, link.id)
    toast({
      message: '関連付けを解除しました（思い出は残っています）',
      action: { label: '元に戻す', onClick: () => linkMusic(db, memoryId, id, link.listenedFrom) },
    })
  }

  const heroStyle = color
    ? ({ '--song-tone': color.tone, '--song-wash': color.wash, '--song-line': color.line } as React.CSSProperties)
    : undefined

  return (
    <article className={sd.page} style={heroStyle}>
      <PageHeader
        fallback="/songs"
        actions={
          <button type="button" className={`${f.button} ${f.small}`} onClick={() => setEditing(true)}>
            編集
          </button>
        }
      />
      <header className={sd.hero}>
        <Artwork music={music} size={176} />
        <h1 className={sd.title}>{music.title}</h1>
        <p className={sd.artist}>{music.artist || 'アーティスト不明'}</p>
        {(music.album || year) && (
          <p className={sd.album}>
            {music.album}
            {music.album && year ? `（${year}年）` : year ? `${year}年` : ''}
          </p>
        )}
        {music.trackViewUrl && (
          <a href={music.trackViewUrl} target="_blank" rel="noopener noreferrer" className={sd.external}>
            Apple Music で聴く
            <Icon name="external" size={13} />
          </a>
        )}
      </header>

      <div className={sd.body}>
        <dl className={sd.facts}>
          <div>
            <dt>初めて聴いた時期</dt>
            <dd>{first ? formatFuzzyDate(first) : <span className={sd.muted}>未記録</span>}</dd>
          </div>
          <div>
            <dt>この曲の思い出</dt>
            <dd>
              {memories.length}件{span && <span className={sd.span}>{span}</span>}
            </dd>
          </div>
        </dl>

        <div className={sd.actions}>
          <Link to={`/memory/new?music=${id}`} className={sd.primary}>
            この曲の思い出を記録する
          </Link>
          <button type="button" className={`${f.button} ${f.small}`} onClick={() => setPicker(true)}>
            既存の思い出に追加
          </button>
        </div>

        <section className={sd.section}>
          <h2 className={sd.sectionTitle}>
            この曲と過ごした時間
            {memories.length > 0 && (
              <button type="button" className={`${f.ghost} ${f.small}`} onClick={() => setManage(!manage)} aria-pressed={manage}>
                {manage ? '整理を終える' : '関連付けを整理'}
              </button>
            )}
          </h2>
          {memories.length === 0 ? (
            <p className={sd.muted}>まだ思い出がありません。「この曲の思い出を記録する」から始められます。</p>
          ) : (
            <div className={sd.timeline}>
              {sections.map((section) => (
                <div key={section.key} className={sd.yearBlock}>
                  {section.label && (
                    <h3 className={section.numeral ? sd.year : sd.band}>{section.label}</h3>
                  )}
                  <ul className={sd.items}>
                    {section.items.map((m) => {
                      const link = linkByMemory.get(m.id)!
                      const cover = coverPhotoOf(archive, m)
                      const zoneYear = section.numeral ? Number(section.label) : undefined
                      return (
                        <li key={m.id} className={sd.item}>
                          <Link to={`/memory/${m.id}`} className={sd.itemLink}>
                            <span className={sd.itemText}>
                              <span className={sd.itemDate}>
                                {!section.numeral && isSingleWinter(m.date)
                                  ? `冬${m.date.start.approx ? '頃' : ''}`
                                  : formatFuzzyDate(m.date, zoneYear)}
                              </span>
                              <span className={sd.itemTitle}>{m.title}</span>
                              <span className={sd.itemListen}>
                                {link.listenedFrom
                                  ? `聴き始めた日　${formatFuzzyDate(link.listenedFrom)}`
                                  : '聴き始めた日　未記録'}
                              </span>
                            </span>
                            {cover && <PhotoThumb photo={cover} size={60} className={sd.itemPhoto} />}
                          </Link>
                          {manage && (
                            <button type="button" className={`${f.ghost} ${f.small}`} onClick={() => unlink(m.id)}>
                              解除
                            </button>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                </div>
              ))}
            </div>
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
  const initialRelease = releaseDay(music.releaseDate)
  const original = initialRelease
    ? `${initialRelease.y}-${String(initialRelease.m).padStart(2, '0')}-${String(initialRelease.d).padStart(2, '0')}`
    : ''
  const [release, setRelease] = useState(original)
  const own = (archive?.photosByOwner.get(music.id) ?? []).filter((p) => p.ownerType === 'music').map((p) => p.id)
  const save = async () => {
    if (!title.trim()) return
    // 変更がなければ iTunes の元の値を保つ。変更・入力したら「YYYY-MM-DD」で保存する
    const releaseDate = release === original ? music.releaseDate : release || null
    await saveMusic(db, { ...music, title, artist, album, releaseDate }, music.id)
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
      <label className={f.field}>
        <span className={f.label}>リリース日</span>
        <input className={f.input} type="date" value={release} onChange={(e) => setRelease(e.target.value)} />
        <span className={f.hint}>
          思い出の日付や聴き始めた日を入力するとき、「リリース日で入れる」で使えます。
          {release === original && isRoughReleaseDate(music.releaseDate) &&
            ' Apple の情報の「1月1日」は年しかわからない仮の日付のことがあるため、日付の入力には年として入れます。正確な日付がわかれば直してください。'}
        </span>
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
