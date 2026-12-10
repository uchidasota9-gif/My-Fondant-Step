/**
 * アーカイブ全体の読み込みと、そこから導く配置・表示行・グループ枠。
 * IndexedDB の変更を監視し、どの画面からの変更でも自動で再計算される。
 */
import { useLiveQuery } from 'dexie-react-hooks'
import { createContext, type ReactNode, useContext, useMemo } from 'react'
import { db } from '../../db/db'
import { loadSnapshot } from '../../db/repo'
import { computeFrames, type FrameLayout } from '../../domain/groupFrames'
import { computeLayout, type LayoutResult } from '../../domain/layout'
import { sanitizeSnapshot } from '../../domain/sanitize'
import { buildRows, type Row } from '../../domain/timelineRows'
import type { ArchiveSnapshot, Id, Memory, MemoryGroup, MemoryMusic, Music, PeriodGroup, Photo } from '../../domain/types'

export interface Archive {
  snapshot: ArchiveSnapshot
  memoryById: Map<Id, Memory>
  musicById: Map<Id, Music>
  groupById: Map<Id, PeriodGroup>
  /** 思い出ごとの曲の関連（並び順どおり） */
  songsByMemory: Map<Id, MemoryMusic[]>
  /** 曲ごとの関連 */
  linksByMusic: Map<Id, MemoryMusic[]>
  groupLinksByMemory: Map<Id, MemoryGroup[]>
  membersByGroup: Map<Id, MemoryGroup[]>
  /** 所有者ごとの写真（並び順どおり） */
  photosByOwner: Map<Id, Photo[]>
  layout: LayoutResult
  rows: Row[]
  frames: FrameLayout
}

const ArchiveContext = createContext<Archive | null>(null)

function groupBy<T, K>(rows: T[], key: (r: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>()
  for (const r of rows) {
    const k = key(r)
    const list = map.get(k)
    if (list) list.push(r)
    else map.set(k, [r])
  }
  return map
}

export function deriveArchive(raw: ArchiveSnapshot): Archive {
  const snapshot = sanitizeSnapshot(raw)
  const songsByMemory = groupBy(
    [...snapshot.memoryMusic].sort((a, b) => a.order - b.order),
    (l) => l.memoryId,
  )
  const linksByMusic = groupBy(snapshot.memoryMusic, (l) => l.musicId)
  const groupLinksByMemory = groupBy(snapshot.memoryGroups, (l) => l.memoryId)
  const membersByGroup = groupBy(snapshot.memoryGroups, (l) => l.groupId)
  const photosByOwner = groupBy(
    [...snapshot.photos].sort((a, b) => a.order - b.order),
    (p) => p.ownerId,
  )
  const layout = computeLayout(snapshot.memories, snapshot.relations)
  const rows = buildRows(layout)
  const membership = new Map<Id, Id[]>()
  for (const [memoryId, links] of groupLinksByMemory) membership.set(memoryId, links.map((l) => l.groupId))
  const frames = computeFrames(rows, membership, snapshot.groups)
  return {
    snapshot,
    memoryById: new Map(snapshot.memories.map((m) => [m.id, m])),
    musicById: new Map(snapshot.music.map((m) => [m.id, m])),
    groupById: new Map(snapshot.groups.map((g) => [g.id, g])),
    songsByMemory,
    linksByMusic,
    groupLinksByMemory,
    membersByGroup,
    photosByOwner,
    layout,
    rows,
    frames,
  }
}

export function ArchiveProvider({ children }: { children: ReactNode }) {
  const snapshot = useLiveQuery(() => loadSnapshot(db), [])
  const archive = useMemo(() => (snapshot ? deriveArchive(snapshot) : null), [snapshot])
  return <ArchiveContext.Provider value={archive}>{children}</ArchiveContext.Provider>
}

/** 読み込み中は null */
export function useArchive(): Archive | null {
  return useContext(ArchiveContext)
}

/** 代表写真（指定がなければ先頭の写真） */
export function coverPhotoOf(archive: Archive, memory: Memory): Photo | null {
  const photos = archive.photosByOwner.get(memory.id) ?? []
  return photos.find((p) => p.id === memory.coverPhotoId) ?? photos[0] ?? null
}

/** 曲のジャケット：自分で設定した画像があればそれ、なければ Apple の画像 URL */
export function ownArtworkOf(archive: Archive, music: Music): Photo | null {
  return (archive.photosByOwner.get(music.id) ?? []).find((p) => p.ownerType === 'music') ?? null
}
