/**
 * 曲の「≡」メニュー。曲の一覧・フォルダ・曲の詳細のどこからでも、同じ操作ができる。
 * - 思い出から外す…（曲と思い出は残る。その曲しかない思い出は外せない）
 * - フォルダに追加…／このフォルダから外す
 * - 曲の情報を編集
 * - アプリから削除
 * 選択モード（曲の一覧・フォルダ）からのまとめての削除・フォルダへの追加も、ここの部品を使う。
 */
import { useState } from 'react'
import { db } from '../../db/db'
import {
  addToFolder,
  createFolder,
  deleteMusicMany,
  reinsertIntoFolder,
  removeFromFolder,
  restoreDeletedMusic,
  restoreMusicLinks,
  saveMusic,
  setOwnerPhotos,
  unlinkMusicFromMemories,
} from '../../db/repo'
import { formatFuzzyDate } from '../../domain/fuzzyDate'
import { isRoughReleaseDate, releaseDay } from '../../domain/releaseDate'
import type { Folder, Music } from '../../domain/types'
import { useArchive } from '../state/archive'
import { deletionNote, useSyncLinked } from '../state/sync'
import f from '../styles/forms.module.css'
import { useFeedback } from './Feedback'
import { Icon } from './Icon'
import { PhotoEditor } from './Photos'
import { Sheet } from './Sheet'
import m from './SongMenu.module.css'

type Panel = 'menu' | 'unlink' | 'folders' | 'edit'

export function SongMenuButton({
  music,
  folder,
  onDeleted,
}: {
  music: Music
  /** フォルダの中から開いたとき、そのフォルダ（「このフォルダから外す」を出す） */
  folder?: Folder
  /** アプリから削除したあと（曲の詳細では一覧へ戻る） */
  onDeleted?: () => void
}) {
  const archive = useArchive()
  const { toast } = useFeedback()
  const deleteSong = useDeleteSong()
  const [panel, setPanel] = useState<Panel | null>(null)
  const close = () => setPanel(null)
  const linkCount = archive?.linksByMusic.get(music.id)?.length ?? 0
  const folderCount = archive?.snapshot.folders.filter((x) => x.musicIds.includes(music.id)).length ?? 0

  const leaveFolder = async () => {
    if (!folder) return
    close()
    const index = await removeFromFolder(db, folder.id, music.id)
    toast({
      message: `「${folder.name}」から外しました（曲は残っています）`,
      action: { label: '元に戻す', onClick: () => reinsertIntoFolder(db, folder.id, music.id, index) },
    })
  }

  return (
    <>
      <button
        type="button"
        className={m.trigger}
        aria-label={`「${music.title}」のメニュー`}
        aria-haspopup="dialog"
        onClick={() => setPanel('menu')}
      >
        <Icon name="menu" size={20} />
      </button>

      {panel === 'menu' && (
        <Sheet open onClose={close} title={music.title}>
          <p className={m.sub}>{music.artist || 'アーティスト不明'}</p>
          <div className={m.actions}>
            <button type="button" className={m.action} disabled={linkCount === 0} onClick={() => setPanel('unlink')}>
              <span>思い出から外す…</span>
              <span className={m.note}>{linkCount ? `${linkCount}件の思い出に入っています` : 'まだ思い出に入っていません'}</span>
            </button>
            <button type="button" className={m.action} onClick={() => setPanel('folders')}>
              <span>フォルダに追加…</span>
              <span className={m.note}>{folderCount ? `${folderCount}件のフォルダに入っています` : 'フォルダに入っていません'}</span>
            </button>
            {folder && (
              <button type="button" className={m.action} onClick={leaveFolder}>
                <span>「{folder.name}」から外す</span>
                <span className={m.note}>曲は残ります</span>
              </button>
            )}
            <button type="button" className={m.action} onClick={() => setPanel('edit')}>
              <span>曲の情報を編集</span>
              <span className={m.note}>曲名・アーティスト・アルバム・リリース日・ジャケット</span>
            </button>
            <button
              type="button"
              className={`${m.action} ${m.danger}`}
              onClick={async () => {
                close()
                if (await deleteSong(music)) onDeleted?.()
              }}
            >
              <span>アプリから削除</span>
              <span className={m.note}>思い出との関連付けとフォルダからも外れます（思い出は残ります）</span>
            </button>
          </div>
        </Sheet>
      )}
      {panel === 'unlink' && <UnlinkSheet music={music} onClose={close} />}
      {panel === 'folders' && <FolderSheet music={music} onClose={close} />}
      {panel === 'edit' && <SongEditSheet music={music} onClose={close} />}
    </>
  )
}

/** 曲をアプリから削除する（確認つき）。削除したら true */
export function useDeleteSong() {
  const deleteSongs = useDeleteSongs()
  return (music: Music): Promise<boolean> => deleteSongs([music])
}

/** 確認の画面に名前を並べる曲の数（それより多ければ「ほか○曲」） */
const NAMES_SHOWN = 5

/**
 * 曲をまとめてアプリから削除する（確認つき）。削除したら true。
 * 思い出との関連付けとフォルダからも外れる（思い出は残る）。削除した曲は最近削除した記録に残り、削除のあと「元に戻す」で戻せる。
 */
export function useDeleteSongs() {
  const archive = useArchive()
  const { toast, confirm } = useFeedback()
  const linked = useSyncLinked()
  return async (songs: Music[]): Promise<boolean> => {
    if (!songs.length) return false
    const target = new Set(songs.map((m) => m.id))
    const memories = new Set(songs.flatMap((m) => (archive?.linksByMusic.get(m.id) ?? []).map((l) => l.memoryId)))
    // 選んだ曲しか入っていない思い出は「曲未設定」になる
    const onlySong = [...memories].filter((id) => (archive?.songsByMemory.get(id) ?? []).every((l) => target.has(l.musicId))).length
    const folders = archive?.snapshot.folders.filter((x) => x.musicIds.some((id) => target.has(id))).length ?? 0
    const single = songs.length === 1
    const ok = await confirm({
      title: single ? `「${songs[0].title}」を削除しますか？` : `${songs.length}曲を削除しますか？`,
      message: (
        <>
          {!single && (
            <p className={m.names}>
              {songs
                .slice(0, NAMES_SHOWN)
                .map((x) => `「${x.title}」`)
                .join('')}
              {songs.length > NAMES_SHOWN && `ほか${songs.length - NAMES_SHOWN}曲`}
            </p>
          )}
          <p>
            {single ? 'この曲' : '選んだ曲'}と思い出{memories.size}件との関連付けも解除されます。思い出そのものは削除されません。
          </p>
          {folders > 0 && <p>フォルダ{folders}件からも外れます。</p>}
          {onlySong > 0 && (
            <p>
              このうち{onlySong}件は、ほかに曲がないため「曲未設定」になります。編集するときに別の曲を選んでください。
            </p>
          )}
          <p>{deletionNote(linked)}</p>
        </>
      ),
      confirmLabel: single ? '削除する' : `${songs.length}曲を削除する`,
      danger: true,
    })
    if (!ok) return false
    const trashIds = await deleteMusicMany(db, [...target])
    toast({
      message: single ? '曲を削除しました' : `${trashIds.length}曲を削除しました`,
      duration: 10_000,
      action: trashIds.length
        ? {
            label: '元に戻す',
            onClick: async () => {
              try {
                const { restored, failed } = await restoreDeletedMusic(db, trashIds)
                if (!failed.length) toast({ message: single ? '曲を元に戻しました' : `${restored}曲を元に戻しました` })
                else if (!restored) toast({ message: failed[0], tone: 'error' })
                else toast({ message: `${restored}曲を元に戻しました。${failed.length}曲は戻せませんでした（${failed[0]}）`, tone: 'error' })
              } catch (e) {
                toast({ message: `元に戻せませんでした：${(e as Error).message}`, tone: 'error' })
              }
            },
          }
        : undefined,
    })
    return true
  }
}

/** 選んだ曲をまとめてフォルダに追加する（新しいフォルダも作れる） */
export function AddToFolderSheet({ songs, exclude, onClose }: { songs: Music[]; exclude?: string; onClose: () => void }) {
  const archive = useArchive()
  const { toast } = useFeedback()
  const [name, setName] = useState('')
  if (!archive) return null
  const ids = songs.map((x) => x.id)
  const folders = [...archive.snapshot.folders]
    .filter((x) => x.id !== exclude)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  const add = async (folder: Folder) => {
    const added = ids.filter((id) => !folder.musicIds.includes(id)).length
    await addToFolder(db, folder.id, ids)
    toast({ message: added ? `「${folder.name}」に${added}曲を追加しました` : `選んだ曲は、すべて「${folder.name}」に入っています` })
    onClose()
  }
  const create = async () => {
    if (!name.trim()) return
    await createFolder(db, name, ids)
    toast({ message: `フォルダ「${name.trim()}」を作り、${ids.length}曲を入れました` })
    onClose()
  }
  return (
    <Sheet open onClose={onClose} title="フォルダに追加" tall>
      <p className={m.sub}>選んだ{songs.length}曲を入れるフォルダを選んでください。すでに入っている曲は、そのままの位置に残ります。</p>
      {folders.length > 0 && (
        <ul className={m.choices}>
          {folders.map((folder) => {
            const inside = ids.filter((id) => folder.musicIds.includes(id)).length
            return (
              <li key={folder.id}>
                <button type="button" className={m.folderChoice} onClick={() => add(folder)}>
                  <Icon name="folder" size={18} />
                  <span className={m.choiceText}>
                    <span className={m.choiceTitle}>{folder.name}</span>
                    <span className={m.note}>
                      {folder.musicIds.length}曲
                      {inside > 0 && (inside === ids.length ? '・選んだ曲はすべて入っています' : `・選んだ曲のうち${inside}曲が入っています`)}
                    </span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
      <div className={m.newFolder}>
        <input
          className={f.input}
          placeholder="新しいフォルダの名前"
          aria-label="新しいフォルダの名前"
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && create()}
        />
        <button type="button" className={`${f.button} ${f.small}`} disabled={!name.trim()} onClick={create}>
          作って追加
        </button>
      </div>
    </Sheet>
  )
}

/** 思い出から外す（選んだ思い出との関連付けだけを解除する） */
function UnlinkSheet({ music, onClose }: { music: Music; onClose: () => void }) {
  const archive = useArchive()
  const { toast } = useFeedback()
  const [selected, setSelected] = useState<Set<string>>(new Set())
  if (!archive) return null
  const linked = new Set((archive.linksByMusic.get(music.id) ?? []).map((l) => l.memoryId))
  const memories = archive.layout.order.filter((id) => linked.has(id)).map((id) => archive.memoryById.get(id)!)
  const isOnlySong = (memoryId: string) => (archive.songsByMemory.get(memoryId)?.length ?? 0) <= 1
  const toggle = (id: string) =>
    setSelected((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const submit = async () => {
    const { removed } = await unlinkMusicFromMemories(db, music.id, [...selected])
    onClose()
    toast({
      message: `${removed.length}件の思い出から外しました（曲と思い出は残っています）`,
      action: { label: '元に戻す', onClick: () => restoreMusicLinks(db, removed) },
    })
  }
  return (
    <Sheet
      open
      onClose={onClose}
      title="思い出から外す"
      tall
      footer={
        <button type="button" className={f.primary} disabled={selected.size === 0} onClick={submit}>
          {selected.size}件の思い出から外す
        </button>
      }
    >
      <p className={m.sub}>「{music.title}」を外す思い出を選んでください。曲と思い出そのものは残ります。</p>
      <ul className={m.choices}>
        {memories.map((memory) => {
          const only = isOnlySong(memory.id)
          return (
            <li key={memory.id}>
              <label className={`${m.choice} ${only ? m.choiceDisabled : ''}`}>
                <input type="checkbox" checked={selected.has(memory.id)} disabled={only} onChange={() => toggle(memory.id)} />
                <span className={m.choiceText}>
                  <span className={m.choiceDate}>{formatFuzzyDate(memory.date)}</span>
                  <span className={m.choiceTitle}>{memory.title}</span>
                  {only && <span className={m.note}>この曲しか入っていないため外せません。思い出の編集で別の曲を追加してから外してください</span>}
                </span>
              </label>
            </li>
          )
        })}
      </ul>
    </Sheet>
  )
}

/** フォルダに追加する（押すごとに入れる／外す。新しいフォルダも作れる） */
function FolderSheet({ music, onClose }: { music: Music; onClose: () => void }) {
  const archive = useArchive()
  const { toast } = useFeedback()
  const [name, setName] = useState('')
  if (!archive) return null
  const folders = [...archive.snapshot.folders].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  const toggle = async (folder: Folder) => {
    if (folder.musicIds.includes(music.id)) {
      await removeFromFolder(db, folder.id, music.id)
      toast({ message: `「${folder.name}」から外しました` })
    } else {
      await addToFolder(db, folder.id, [music.id])
      toast({ message: `「${folder.name}」に追加しました` })
    }
  }
  const create = async () => {
    if (!name.trim()) return
    await createFolder(db, name, [music.id])
    toast({ message: `フォルダ「${name.trim()}」を作って追加しました` })
    setName('')
  }
  return (
    <Sheet
      open
      onClose={onClose}
      title="フォルダに追加"
      tall
    >
      <p className={m.sub}>「{music.title}」を入れるフォルダを選んでください。押すと入れる・外すが切り替わります。</p>
      {folders.length > 0 && (
        <ul className={m.choices}>
          {folders.map((folder) => {
            const inside = folder.musicIds.includes(music.id)
            return (
              <li key={folder.id}>
                <button type="button" className={m.folderChoice} aria-pressed={inside} onClick={() => toggle(folder)}>
                  <Icon name="folder" size={18} />
                  <span className={m.choiceText}>
                    <span className={m.choiceTitle}>{folder.name}</span>
                    <span className={m.note}>{folder.musicIds.length}曲</span>
                  </span>
                  {inside && <Icon name="check" size={18} />}
                </button>
              </li>
            )
          })}
        </ul>
      )}
      <div className={m.newFolder}>
        <input
          className={f.input}
          placeholder="新しいフォルダの名前"
          aria-label="新しいフォルダの名前"
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && create()}
        />
        <button type="button" className={`${f.button} ${f.small}`} disabled={!name.trim()} onClick={create}>
          作って追加
        </button>
      </div>
    </Sheet>
  )
}

export function SongEditSheet({ music, onClose }: { music: Music; onClose: () => void }) {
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
          思い出の日付を入力するとき、「リリース日で入れる」で使えます。
          {release === original &&
            isRoughReleaseDate(music.releaseDate) &&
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
