/** 一覧用のコンパクトな思い出の行（検索結果・グループ・曲のページで使う） */
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { currentIn, useSplitView } from '../layout/splitView'
import { formatFuzzyDate } from '../../domain/fuzzyDate'
import type { Memory } from '../../domain/types'
import { coverPhotoOf, useArchive } from '../state/archive'
import { Artwork, PhotoThumb } from './Media'
import s from './MemoryListItem.module.css'

export function MemoryListItem({
  memory,
  extra,
  trailing,
  onSelect,
  selected,
  disabled,
}: {
  memory: Memory
  extra?: ReactNode
  trailing?: ReactNode
  /** 指定すると、詳細へ移動せず選択に使う */
  onSelect?: () => void
  selected?: boolean
  disabled?: boolean
}) {
  const archive = useArchive()
  const view = useSplitView()
  if (!archive) return null
  const firstSong = archive.songsByMemory.get(memory.id)?.[0]
  const music = firstSong ? archive.musicById.get(firstSong.musicId) : null
  const cover = coverPhotoOf(archive, memory)
  const body = (
    <>
      <Artwork music={music} size={40} />
      <span className={s.text}>
        <span className={s.date}>{formatFuzzyDate(memory.date)}</span>
        <span className={s.title}>{memory.title}</span>
        {music ? (
          <span className={s.song}>
            {music.title}
            <span className={s.artist}>{music.artist}</span>
          </span>
        ) : (
          <span className={s.noSong}>曲未設定</span>
        )}
        {extra}
      </span>
      {cover && <PhotoThumb photo={cover} size={44} />}
    </>
  )
  return (
    <li className={s.item} data-selected={selected || undefined}>
      {onSelect ? (
        <button type="button" className={s.link} onClick={onSelect} disabled={disabled} aria-pressed={selected}>
          {body}
        </button>
      ) : (
        <Link to={`/memory/${memory.id}`} className={s.link} aria-current={currentIn(view, `/memory/${memory.id}`)}>
          {body}
        </Link>
      )}
      {trailing}
    </li>
  )
}
