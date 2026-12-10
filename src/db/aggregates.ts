/**
 * 記録の「まとまり」。同期・最近削除した記録・以前の内容は、このまとまりを単位に扱う。
 *
 * | 種類 | キー | 含むもの |
 * |---|---|---|
 * | 思い出 | m:<id> | 思い出、曲との関連（並び順）、グループとの関連、写真の情報 |
 * | 曲 | s:<id> | 曲、自分で設定した画像の情報 |
 * | 期間グループ | g:<id> | グループ、グループ写真の情報 |
 * | フォルダ | f:<id> | フォルダ |
 * | 前後関係 | r:<id> | 関係1件 |
 *
 * 写真のデータ（バイナリ）は含めない。下書き中の写真も含めない。
 */
import { contentHash } from '../domain/hash'
import type {
  ArchiveSnapshot,
  Folder,
  Memory,
  MemoryGroup,
  MemoryMusic,
  Music,
  OrderRelation,
  PeriodGroup,
  Photo,
  PhotoOwnerType,
} from '../domain/types'
import type { ArchiveDB } from './db'

export type AggKind = 'm' | 's' | 'g' | 'f' | 'r'

export interface MemoryAgg {
  kind: 'm'
  memory: Memory
  songs: MemoryMusic[]
  groups: MemoryGroup[]
  photos: Photo[]
}
export interface MusicAgg {
  kind: 's'
  music: Music
  photos: Photo[]
}
export interface GroupAgg {
  kind: 'g'
  group: PeriodGroup
  photos: Photo[]
}
export interface FolderAgg {
  kind: 'f'
  folder: Folder
}
export interface RelationAgg {
  kind: 'r'
  relation: OrderRelation
}
export type Aggregate = MemoryAgg | MusicAgg | GroupAgg | FolderAgg | RelationAgg

export const KIND_LABEL: Record<AggKind, string> = {
  m: '思い出',
  s: '曲',
  g: '期間グループ',
  f: 'フォルダ',
  r: '前後関係',
}

const PHOTO_OWNER: Partial<Record<AggKind, Exclude<PhotoOwnerType, 'draft'>>> = { m: 'memory', s: 'music', g: 'group' }

export function aggKey(kind: AggKind, id: string): string {
  return `${kind}:${id}`
}

export function parseAggKey(key: string): { kind: AggKind; id: string } | null {
  const m = /^([msgfr]):(.+)$/.exec(key)
  return m ? { kind: m[1] as AggKind, id: m[2] } : null
}

export function aggregateId(agg: Aggregate): string {
  switch (agg.kind) {
    case 'm':
      return agg.memory.id
    case 's':
      return agg.music.id
    case 'g':
      return agg.group.id
    case 'f':
      return agg.folder.id
    case 'r':
      return agg.relation.id
  }
}

export function aggregateKey(agg: Aggregate): string {
  return aggKey(agg.kind, aggregateId(agg))
}

const byOrderThenId = (a: { order: number; id: string }, b: { order: number; id: string }) =>
  a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

function ownPhotos(photos: Photo[], ownerType: Exclude<PhotoOwnerType, 'draft'>, ownerId: string): Photo[] {
  return photos
    .map((p) => (p.ownerType === ownerType && p.ownerId === ownerId ? p : { ...p, ownerType, ownerId }))
    .sort(byOrderThenId)
}

/**
 * 決まった形にする（どの端末で作っても同じハッシュになるように）：
 * 子の並びを決まった順にし、子の持ち主の項目をこのまとまりに合わせる。
 */
export function normalizeAggregate<T extends Aggregate>(agg: T): T {
  switch (agg.kind) {
    case 'm': {
      const id = agg.memory.id
      return {
        ...agg,
        songs: agg.songs.map((l) => (l.memoryId === id ? l : { ...l, memoryId: id })).sort(byOrderThenId),
        groups: agg.groups
          .map((l) => (l.memoryId === id ? l : { ...l, memoryId: id }))
          .sort((a, b) =>
            a.groupId < b.groupId ? -1 : a.groupId > b.groupId ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
          ),
        photos: ownPhotos(agg.photos, 'memory', id),
      }
    }
    case 's':
      return { ...agg, photos: ownPhotos(agg.photos, 'music', agg.music.id) }
    case 'g':
      return { ...agg, photos: ownPhotos(agg.photos, 'group', agg.group.id) }
    default:
      return agg
  }
}

export function hashAggregate(agg: Aggregate): string {
  return contentHash(normalizeAggregate(agg))
}

export function aggregatePhotos(agg: Aggregate): Photo[] {
  return agg.kind === 'm' || agg.kind === 's' || agg.kind === 'g' ? agg.photos : []
}

export function aggregatePhotoIds(agg: Aggregate): string[] {
  return aggregatePhotos(agg).map((p) => p.id)
}

/** 記録の更新日時（同期を始めたときの、それまでの記録の版に使う） */
export function aggregateTime(agg: Aggregate): string {
  switch (agg.kind) {
    case 'm':
      return agg.memory.updatedAt
    case 's':
      return agg.music.updatedAt
    case 'g':
      return agg.group.updatedAt
    case 'f':
      return agg.folder.updatedAt
    case 'r':
      return agg.relation.createdAt
  }
}

/** 一覧に出す名前 */
export function aggregateTitle(agg: Aggregate): string {
  switch (agg.kind) {
    case 'm':
      return agg.memory.title.trim() || '（タイトルなし）'
    case 's':
      return agg.music.artist.trim() ? `${agg.music.title}（${agg.music.artist}）` : agg.music.title
    case 'g':
      return agg.group.name.trim() || '（名前のないグループ）'
    case 'f':
      return agg.folder.name
    case 'r':
      return '前後関係'
  }
}

function groupBy<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const r of rows) {
    const k = key(r)
    const list = map.get(k)
    if (list) list.push(r)
    else map.set(k, [r])
  }
  return map
}

/** DB 全体（写真のデータを除く）から、すべてのまとまりを作る。持ち主のいない関連・写真は含めない */
export function buildAggregates(s: ArchiveSnapshot): Map<string, Aggregate> {
  const songs = groupBy(s.memoryMusic, (l) => l.memoryId)
  const groups = groupBy(s.memoryGroups, (l) => l.memoryId)
  const photos = groupBy(
    s.photos.filter((p) => p.ownerType !== 'draft'),
    (p) => `${p.ownerType}:${p.ownerId}`,
  )
  const out = new Map<string, Aggregate>()
  const add = (agg: Aggregate) => out.set(aggregateKey(agg), normalizeAggregate(agg))
  for (const memory of s.memories) {
    add({
      kind: 'm',
      memory,
      songs: songs.get(memory.id) ?? [],
      groups: groups.get(memory.id) ?? [],
      photos: photos.get(`memory:${memory.id}`) ?? [],
    })
  }
  for (const music of s.music) add({ kind: 's', music, photos: photos.get(`music:${music.id}`) ?? [] })
  for (const group of s.groups) add({ kind: 'g', group, photos: photos.get(`group:${group.id}`) ?? [] })
  for (const folder of s.folders) add({ kind: 'f', folder })
  for (const relation of s.relations) add({ kind: 'r', relation })
  return out
}

/** まとまりを構成する行を扱うテーブル（トランザクションに含めるもの） */
export function aggregateTables(db: ArchiveDB) {
  return [db.memories, db.music, db.groups, db.folders, db.relations, db.memoryMusic, db.memoryGroups, db.photos]
}

async function ownedPhotos(db: ArchiveDB, kind: AggKind, id: string): Promise<Photo[]> {
  const owner = PHOTO_OWNER[kind]
  return owner ? db.photos.where('[ownerType+ownerId]').equals([owner, id]).toArray() : []
}

/** DB から1つのまとまりを読む（トランザクションの中で呼ぶ）。なければ undefined */
export async function readAggregate(db: ArchiveDB, key: string): Promise<Aggregate | undefined> {
  const parsed = parseAggKey(key)
  if (!parsed) return undefined
  const { kind, id } = parsed
  switch (kind) {
    case 'm': {
      const memory = await db.memories.get(id)
      if (!memory) return undefined
      const [songs, groups, photos] = await Promise.all([
        db.memoryMusic.where('memoryId').equals(id).toArray(),
        db.memoryGroups.where('memoryId').equals(id).toArray(),
        ownedPhotos(db, kind, id),
      ])
      return normalizeAggregate({ kind, memory, songs, groups, photos })
    }
    case 's': {
      const music = await db.music.get(id)
      return music ? normalizeAggregate({ kind, music, photos: await ownedPhotos(db, kind, id) }) : undefined
    }
    case 'g': {
      const group = await db.groups.get(id)
      return group ? normalizeAggregate({ kind, group, photos: await ownedPhotos(db, kind, id) }) : undefined
    }
    case 'f': {
      const folder = await db.folders.get(id)
      return folder ? { kind, folder } : undefined
    }
    case 'r': {
      const relation = await db.relations.get(id)
      return relation ? { kind, relation } : undefined
    }
  }
}

/** 写真の情報を、このまとまりのものとして書き換える（持ち主の食い違いを防ぐ） */
async function replacePhotos(db: ArchiveDB, kind: AggKind, id: string, next: Photo[]): Promise<string[]> {
  const owner = PHOTO_OWNER[kind]
  if (!owner) return []
  const current = await ownedPhotos(db, kind, id)
  const keep = new Set(next.map((p) => p.id))
  const removed = current.filter((p) => !keep.has(p.id)).map((p) => p.id)
  await db.photos.bulkDelete(removed)
  await db.photos.bulkPut(next.map((p) => ({ ...p, ownerType: owner, ownerId: id })))
  return removed
}

/**
 * まとまりを DB に書き込み、そのまとまりの行をこの内容に置き換える（トランザクションの中で呼ぶ）。
 * 外れた写真の ID を返す（写真のデータの扱いは呼び出し側が決める）。
 */
export async function writeAggregate(db: ArchiveDB, agg: Aggregate): Promise<string[]> {
  const id = aggregateId(agg)
  switch (agg.kind) {
    case 'm': {
      await db.memories.put(agg.memory)
      const songs = agg.songs.map((l) => ({ ...l, memoryId: id }))
      const groups = agg.groups.map((l) => ({ ...l, memoryId: id }))
      const [oldSongs, oldGroups] = await Promise.all([
        db.memoryMusic.where('memoryId').equals(id).primaryKeys(),
        db.memoryGroups.where('memoryId').equals(id).primaryKeys(),
      ])
      const songIds = new Set(songs.map((l) => l.id))
      const groupIds = new Set(groups.map((l) => l.id))
      await db.memoryMusic.bulkDelete(oldSongs.filter((k) => !songIds.has(k)))
      await db.memoryGroups.bulkDelete(oldGroups.filter((k) => !groupIds.has(k)))
      await db.memoryMusic.bulkPut(songs)
      await db.memoryGroups.bulkPut(groups)
      return replacePhotos(db, 'm', id, agg.photos)
    }
    case 's':
      await db.music.put(agg.music)
      return replacePhotos(db, 's', id, agg.photos)
    case 'g':
      await db.groups.put(agg.group)
      return replacePhotos(db, 'g', id, agg.photos)
    case 'f':
      await db.folders.put(agg.folder)
      return []
    case 'r':
      await db.relations.put(agg.relation)
      return []
  }
}

/**
 * まとまりの行を DB から取り除く（トランザクションの中で呼ぶ）。外れた写真の ID を返す。
 * ほかのまとまりからの参照（曲への関連など）はここでは変えない。
 */
export async function removeAggregate(db: ArchiveDB, key: string): Promise<string[]> {
  const parsed = parseAggKey(key)
  if (!parsed) return []
  const { kind, id } = parsed
  switch (kind) {
    case 'm':
      await db.memoryMusic.where('memoryId').equals(id).delete()
      await db.memoryGroups.where('memoryId').equals(id).delete()
      await db.memories.delete(id)
      return replacePhotos(db, kind, id, [])
    case 's':
      await db.music.delete(id)
      return replacePhotos(db, kind, id, [])
    case 'g':
      await db.groups.delete(id)
      return replacePhotos(db, kind, id, [])
    case 'f':
      await db.folders.delete(id)
      return []
    case 'r':
      await db.relations.delete(id)
      return []
  }
}
