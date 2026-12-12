/** 曲の一覧・フォルダ・曲の詳細（曲から思い出を作る導線を含む） */
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { db } from '../../db/db'
import { deleteFolder, linkMusic, reinsertManyIntoFolder, removeManyFromFolder, renameFolder, restoreMusicLinks, unlinkMusic } from '../../db/repo'
import { dateInterval, type FuzzyDate, formatFuzzyDate, isSingleWinter } from '../../domain/fuzzyDate'
import { releaseDatePoint } from '../../domain/releaseDate'
import { normalizeText } from '../../domain/search'
import { zoneOfKey } from '../../domain/timelineRows'
import type { Folder, Music } from '../../domain/types'
import { useFeedback } from '../components/Feedback'
import { Icon } from '../components/Icon'
import { Artwork, PhotoThumb } from '../components/Media'
import { PageHeader } from '../components/PageHeader'
import { MemoryPicker } from '../components/Pickers'
import { Sheet } from '../components/Sheet'
import { AddToFolderSheet, SongEditSheet, SongMenuButton, useDeleteSong, useDeleteSongs } from '../components/SongMenu'
import { SelectableSong, SelectionBar, SelectionButtons, type SongSelection, useSongSelection } from '../components/SongSelection'
import { SongPicker } from '../components/SongPicker'
import { useArtworkColor } from '../hooks/artworkColor'
import { currentIn, useSplitView } from '../layout/splitView'
import { type Archive, coverPhotoOf, useArchive } from '../state/archive'
import { useDeletedToast } from '../hooks/undoDelete'
import { deletionNote, useSyncLinked } from '../state/sync'
import f from '../styles/forms.module.css'
import d from './DetailPage.module.css'
import fo from './Folders.module.css'
import s from './ListPage.module.css'
import sd from './SongDetail.module.css'

type Sort = 'recent' | 'artist' | 'memories'

/** その曲の思い出のうち、最も古い日付（期間なら始まり） */
function firstMemoryDate(archive: Archive, musicId: string): FuzzyDate | null {
  const dates = (archive.linksByMusic.get(musicId) ?? [])
    .map((l) => archive.memoryById.get(l.memoryId)?.date)
    .filter((x) => x !== undefined)
  if (!dates.length) return null
  const first = dates.sort((a, b) => dateInterval(a)[0] - dateInterval(b)[0])[0]
  return { start: first.start }
}

const FOLDER_SOURCE: Record<Folder['source'], string> = {
  youtube: 'YouTube のプレイリストから',
  list: '貼り付けた一覧から',
  manual: '',
}

/** フォルダの表紙（4曲以上なら先頭4曲のジャケットを 2×2 で、それより少なければ1曲目のジャケット） */
function FolderCover({ folder, size }: { folder: Folder; size: number }) {
  const archive = useArchive()
  const songs = folder.musicIds.map((id) => archive?.musicById.get(id)).filter((m) => m !== undefined).slice(0, 4)
  if (songs.length < 4) {
    return (
      <span className={`${fo.cover} ${fo.single}`} style={{ width: size, height: size }} aria-hidden="true">
        {songs[0] ? <Artwork music={songs[0]} size={size} /> : <Icon name="folder" size={Math.round(size / 3)} />}
      </span>
    )
  }
  return (
    <span className={fo.cover} style={{ width: size, height: size }} aria-hidden="true">
      {songs.map((m, i) => (
        <Artwork key={i} music={m} size={size / 2} />
      ))}
    </span>
  )
}

/** 曲の一覧の1行（≡メニューつき。選択モードでは、押すと選ぶ・外す） */
function SongRow({ archive, music, folder, selection }: { archive: Archive; music: Music; folder?: Folder; selection?: SongSelection }) {
  const count = archive.linksByMusic.get(music.id)?.length ?? 0
  const first = firstMemoryDate(archive, music.id)
  const view = useSplitView()
  const body = (
    <>
      <Artwork music={music} size={48} />
      <span className={s.rowText}>
        <span className={s.rowTitle}>{music.title}</span>
        <span className={s.rowSub}>{music.artist || 'アーティスト不明'}</span>
        <span className={s.rowMeta}>
          思い出 {count}件{first && `　最初の思い出 ${formatFuzzyDate(first)}`}
        </span>
      </span>
    </>
  )
  if (selection?.active) {
    return (
      <li className={fo.rowItem}>
        <SelectableSong picked={selection.isPicked(music.id)} onToggle={() => selection.toggle(music.id)}>
          {body}
        </SelectableSong>
      </li>
    )
  }
  return (
    <li className={fo.rowItem}>
      <Link to={`/songs/${music.id}`} className={s.row} aria-current={currentIn(view, `/songs/${music.id}`)}>
        {body}
      </Link>
      <SongMenuButton music={music} folder={folder} />
    </li>
  )
}

/** 選んだ曲への操作（フォルダに追加・フォルダから外す・削除） */
function SelectionActions({ selection, folder }: { selection: SongSelection; folder?: Folder }) {
  const { toast } = useFeedback()
  const deleteSongs = useDeleteSongs()
  const [adding, setAdding] = useState(false)
  const picked = selection.picked
  const none = picked.length === 0
  const leave = async () => {
    if (!folder) return
    const removed = await removeManyFromFolder(
      db,
      folder.id,
      picked.map((m) => m.id),
    )
    selection.clear()
    toast({
      message: `「${folder.name}」から${removed.length}曲を外しました（曲は残っています）`,
      action: { label: '元に戻す', onClick: () => reinsertManyIntoFolder(db, folder.id, removed) },
    })
  }
  return (
    <SelectionBar selection={selection}>
      <button type="button" className={`${f.button} ${f.small}`} disabled={none} onClick={() => setAdding(true)}>
        フォルダに追加
      </button>
      {folder && (
        <button type="button" className={`${f.button} ${f.small}`} disabled={none} onClick={leave}>
          フォルダから外す
        </button>
      )}
      <button
        type="button"
        className={`${f.danger} ${f.small}`}
        disabled={none}
        onClick={async () => {
          if (await deleteSongs(picked)) selection.clear()
        }}
      >
        {folder ? 'アプリから削除' : '削除'}
      </button>
      {adding && <AddToFolderSheet songs={picked} exclude={folder?.id} onClose={() => setAdding(false)} />}
    </SelectionBar>
  )
}

export function SongsPage() {
  const archive = useArchive()
  const navigate = useNavigate()
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<Sort>('recent')
  const [picker, setPicker] = useState(false)
  const view = useSplitView()
  const tokens = normalizeText(q).split(' ').filter(Boolean)
  const count = (m: Music) => archive?.linksByMusic.get(m.id)?.length ?? 0
  const list = (archive?.snapshot.music ?? [])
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
  const selection = useSongSelection(list)
  if (!archive) return <p className={s.loading}>読み込んでいます…</p>
  const folders = [...archive.snapshot.folders].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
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
      <p className={s.lead}>曲を検索して登録し、その曲にまつわる思い出を記録できます。「まとめて登録」では、プレイリストの曲を一度に登録でき、フォルダにまとまります。</p>
      {folders.length > 0 && (
        <section className={fo.section} aria-label="フォルダ">
          <h2 className={fo.heading}>フォルダ</h2>
          <ul className={fo.strip}>
            {folders.map((folder) => (
              <li key={folder.id}>
                <Link to={`/songs/folders/${folder.id}`} className={fo.card} aria-current={currentIn(view, `/songs/folders/${folder.id}`)}>
                  <FolderCover folder={folder} size={112} />
                  <span className={fo.cardName}>{folder.name}</span>
                  <span className={fo.cardMeta}>{folder.musicIds.length}曲</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {archive.snapshot.music.length > 0 && (
        <div className={fo.listHead}>
          <h2 className={fo.heading}>すべての曲（{archive.snapshot.music.length}）</h2>
          <SelectionButtons selection={selection} />
        </div>
      )}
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
          {list.map((m) => (
            <SongRow key={m.id} archive={archive} music={m} selection={selection} />
          ))}
        </ul>
      )}
      {selection.active && archive.snapshot.music.length > 0 && <SelectionActions selection={selection} />}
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
  const { toast } = useFeedback()
  const deleteSong = useDeleteSong()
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
  const first = firstMemoryDate(archive, id)
  const released = releaseDatePoint(music.releaseDate)
  const year = released ? released.y : null

  const remove = async () => {
    if (await deleteSong(music)) navigate('/songs', { replace: true })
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
      action: { label: '元に戻す', onClick: () => restoreMusicLinks(db, [link]) },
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
          <>
            <button type="button" className={`${f.button} ${f.small}`} onClick={() => setEditing(true)}>
              編集
            </button>
            <SongMenuButton music={music} onDeleted={() => navigate('/songs', { replace: true })} />
          </>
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
            <dt>最初の思い出</dt>
            <dd>{first ? formatFuzzyDate(first) : <span className={sd.muted}>まだありません</span>}</dd>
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

/** フォルダの中身（プレイリストの順） */
export function FolderPage() {
  const { id = '' } = useParams()
  const archive = useArchive()
  const navigate = useNavigate()
  const { toast, confirm } = useFeedback()
  const linked = useSyncLinked()
  const deletedToast = useDeletedToast()
  const [menu, setMenu] = useState<'menu' | 'rename' | null>(null)
  const [name, setName] = useState('')
  const folder = archive?.snapshot.folders.find((x) => x.id === id)
  const songs = folder ? folder.musicIds.map((mid) => archive?.musicById.get(mid)).filter((m) => m !== undefined) : []
  const selection = useSongSelection(songs)
  if (!archive) return <p className={s.loading}>読み込んでいます…</p>
  if (!folder) {
    return (
      <div>
        <PageHeader fallback="/songs" />
        <p className={s.loading}>このフォルダは見つかりません（削除された可能性があります）。</p>
      </div>
    )
  }
  const remove = async () => {
    setMenu(null)
    const ok = await confirm({
      title: `フォルダ「${folder.name}」を削除しますか？`,
      message: (
        <>
          <p>フォルダだけを削除します。中の曲（{songs.length}曲）はアプリに残ります。</p>
          <p>{deletionNote(linked)}</p>
        </>
      ),
      confirmLabel: '削除する',
      danger: true,
    })
    if (!ok) return
    const trashId = await deleteFolder(db, folder.id)
    deletedToast('フォルダを削除しました（曲は残っています）', trashId)
    navigate('/songs', { replace: true })
  }
  return (
    <div>
      <PageHeader
        fallback="/songs"
        actions={
          <button
            type="button"
            className={fo.menuButton}
            aria-label="フォルダのメニュー"
            aria-haspopup="dialog"
            onClick={() => setMenu('menu')}
          >
            <Icon name="menu" size={20} />
          </button>
        }
      />
      <div className={s.page}>
        <header className={fo.header}>
          <FolderCover folder={folder} size={88} />
          <div className={fo.headerText}>
            <h1 className={s.title}>{folder.name}</h1>
            <p className={s.lead}>
              {songs.length}曲{FOLDER_SOURCE[folder.source] && `・${FOLDER_SOURCE[folder.source]}`}
            </p>
          </div>
        </header>
        {songs.length === 0 ? (
          <p className={s.empty}>このフォルダには曲がありません。曲の「≡」→「フォルダに追加」から入れられます。</p>
        ) : (
          <>
            <div className={fo.listHead}>
              <h2 className={fo.heading}>曲（{songs.length}）</h2>
              <SelectionButtons selection={selection} />
            </div>
            <ul className={s.list}>
              {songs.map((m) => (
                <SongRow key={m.id} archive={archive} music={m} folder={folder} selection={selection} />
              ))}
            </ul>
          </>
        )}
        {selection.active && songs.length > 0 && <SelectionActions selection={selection} folder={folder} />}
      </div>
      {menu === 'menu' && (
        <Sheet open onClose={() => setMenu(null)} title={folder.name}>
          <div className={fo.actions}>
            <button
              type="button"
              className={fo.action}
              onClick={() => {
                setName(folder.name)
                setMenu('rename')
              }}
            >
              名前を変更
            </button>
            <button type="button" className={`${fo.action} ${fo.danger}`} onClick={remove}>
              フォルダを削除（曲は残ります）
            </button>
          </div>
        </Sheet>
      )}
      {menu === 'rename' && (
        <Sheet
          open
          onClose={() => setMenu(null)}
          title="フォルダの名前"
          footer={
            <button
              type="button"
              className={f.primary}
              disabled={!name.trim()}
              onClick={async () => {
                await renameFolder(db, folder.id, name)
                setMenu(null)
                toast({ message: '名前を変更しました' })
              }}
            >
              保存する
            </button>
          }
        >
          <input className={f.input} aria-label="フォルダの名前" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </Sheet>
      )}
    </div>
  )
}
