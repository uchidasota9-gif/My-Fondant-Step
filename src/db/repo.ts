/**
 * データの読み書き。複数のテーブルにまたがる変更は必ず1つのトランザクションで行い、
 * 途中で失敗したときに中途半端な状態が残らないようにする。
 */
import type { Table } from 'dexie'
import { allowedInterval, type FuzzyDate, normalizeFuzzyDate } from '../domain/fuzzyDate'
import type { Grade } from '../domain/grade'
import { keyRange } from '../domain/layout'
import { entryKey } from '../domain/songImport'
import type { PlacementUpdate } from '../domain/reorder'
import type {
  ArchiveSnapshot,
  Draft,
  Folder,
  FrameMode,
  Memory,
  MemoryGroup,
  MemoryMusic,
  Music,
  OrderRelation,
  PeriodGroup,
  Photo,
  PhotoData,
  PhotoOwnerType,
  RelationType,
} from '../domain/types'
import { contentHash } from '../domain/hash'
import { aggKey, aggregateTables, type GroupAgg, type MemoryAgg, readAggregate } from './aggregates'
import { type ArchiveDB, newId, nowIso } from './db'
import { captureHistory, captureTrash, releasePhotoData, restoreFromTrash, retainedPhotoIds } from './trash'

// ───────────────────────── 読み込み ─────────────────────────

export async function loadSnapshot(db: ArchiveDB): Promise<ArchiveSnapshot> {
  return db.transaction('r', db.dataTables, async () => {
    const [memories, music, groups, memoryMusic, memoryGroups, relations, photos, folders] = await Promise.all([
      db.memories.toArray(),
      db.music.toArray(),
      db.groups.toArray(),
      db.memoryMusic.toArray(),
      db.memoryGroups.toArray(),
      db.relations.toArray(),
      db.photos.toArray(),
      db.folders.toArray(),
    ])
    return { memories, music, groups, memoryMusic, memoryGroups, relations, photos, folders }
  })
}

// ───────────────────────── 設定 ─────────────────────────

export async function getSetting<T>(db: ArchiveDB, key: string, fallback: T): Promise<T> {
  const row = await db.settings.get(key)
  return row === undefined ? fallback : (row.value as T)
}

export async function setSetting(db: ArchiveDB, key: string, value: unknown): Promise<void> {
  await db.settings.put({ key, value })
}

/** 最後にデータを変更した日時（バックアップの案内に使う） */
async function markChanged(db: ArchiveDB): Promise<void> {
  await db.settings.put({ key: 'lastChangeAt', value: nowIso() })
}

/**
 * 関連・位置・写真などを変えた記録の更新日時を進める（トランザクションの中で呼ぶ）。
 * 同期を始めるときの版と、バックアップの「新しい方を残す」の判断に使う。
 */
async function touch(table: Table<{ id: string; updatedAt: string }, string>, ids: Iterable<string>, now = nowIso()) {
  const unique = [...new Set(ids)]
  if (unique.length) await table.where(':id').anyOf(unique).modify({ updatedAt: now })
}

// ───────────────────────── 思い出 ─────────────────────────

export interface MemoryInput {
  title: string
  body: string
  date: FuzzyDate
  grade: Grade | null
  age: string
  affiliations: string[]
  place: string
  /** 並び順どおり（先頭が代表曲） */
  songs: { musicId: string }[]
  groupIds: string[]
  /** 並び順どおり。写真は事前に addPhoto で保存済みであること */
  photoIds: string[]
  coverPhotoId: string | null
}

export interface SaveMemoryOptions {
  id?: string
  /** 入力途中の下書き（保存したら削除する） */
  draftId?: string
  /** 日付の変更で成り立たなくなり、ユーザーが削除を承認した前後関係 */
  removeRelationIds?: string[]
  /**
   * 保存の直前に比べた、いまの記録の内容のハッシュ（editInputHash）。
   * 比べたあとに記録が変わっていたら保存せず EditChangedError にする（もう一度比べ直すため）
   */
  expectHash?: string
  /** ほかでの変更を上書きする：いまの内容を「以前の内容」に残してから保存する */
  overwrite?: boolean
}

/** 編集画面で比べたあとに、記録が変わった（もう一度比べ直す） */
export class EditChangedError extends Error {
  constructor() {
    super('保存の直前に、ほかの端末（または別の画面）で記録が変わりました')
    this.name = 'EditChangedError'
  }
}

/** 編集画面の項目の形にした、いまの思い出 */
export function memoryInputOf(agg: MemoryAgg): MemoryInput {
  const m = agg.memory
  return {
    title: m.title,
    body: m.body,
    date: m.date,
    grade: m.grade,
    age: m.age,
    affiliations: m.affiliations,
    place: m.place,
    songs: agg.songs.map((l) => ({ musicId: l.musicId })),
    groupIds: agg.groups.map((l) => l.groupId),
    photoIds: agg.photos.map((p) => p.id),
    coverPhotoId: m.coverPhotoId,
  }
}

/** 編集画面の項目の形にした、いまのグループ */
export function groupInputOf(agg: GroupAgg): GroupInput {
  const g = agg.group
  return { name: g.name, description: g.description, date: g.date, frameMode: g.frameMode, photoIds: g.coverPhotoId ? [g.coverPhotoId] : [] }
}

/** 比べるためのハッシュ */
export function editInputHash(input: MemoryInput | GroupInput | null): string {
  return contentHash(input)
}

async function readInputInTx(db: ArchiveDB, kind: 'm' | 'g', id: string): Promise<MemoryInput | GroupInput | null> {
  const agg = await readAggregate(db, aggKey(kind, id))
  if (agg?.kind === 'm') return memoryInputOf(agg)
  if (agg?.kind === 'g') return groupInputOf(agg)
  return null
}

/** いまの思い出を、編集画面の項目の形で読む（なければ null） */
export async function readMemoryInput(db: ArchiveDB, id: string): Promise<MemoryInput | null> {
  return db.transaction('r', aggregateTables(db), async () => (await readInputInTx(db, 'm', id)) as MemoryInput | null)
}

/** いまのグループを、編集画面の項目の形で読む（なければ null） */
export async function readGroupInput(db: ArchiveDB, id: string): Promise<GroupInput | null> {
  return db.transaction('r', aggregateTables(db), async () => (await readInputInTx(db, 'g', id)) as GroupInput | null)
}

/** 保存の直前の確認と、上書きする内容を以前の内容に残す（トランザクションの中で呼ぶ） */
async function guardEdit(db: ArchiveDB, kind: 'm' | 'g', id: string, opts: { expectHash?: string; overwrite?: boolean }, now: string) {
  if (opts.expectHash !== undefined && editInputHash(await readInputInTx(db, kind, id)) !== opts.expectHash) {
    throw new EditChangedError()
  }
  if (opts.overwrite) await captureHistory(db, aggKey(kind, id), 'overwrite', now)
}

export async function saveMemory(
  db: ArchiveDB,
  input: MemoryInput,
  opts: SaveMemoryOptions = {},
): Promise<{ id: string; positionReset: boolean }> {
  const id = opts.id ?? newId()
  const now = nowIso()
  let positionReset = false
  await db.transaction('rw', [...db.dataTables, db.photoData, db.drafts, db.settings, db.trash, db.history], async () => {
    const existing = opts.id ? await db.memories.get(opts.id) : undefined
    if (opts.id && !existing) throw new Error('編集中の思い出が見つかりません（削除された可能性があります）')
    if (opts.id) await guardEdit(db, 'm', opts.id, opts, now)
    const date = normalizeFuzzyDate(input.date)
    let placement = existing?.placement
    if (!placement) {
      // 新しい記録は、同じ位置に並ぶ既存の記録より下に置く
      const all = await db.memories.toArray()
      const maxTie = all.reduce((m, x) => Math.max(m, x.placement.tieOrder), 0)
      placement = { posKey: null, tieOrder: Math.ceil(maxTie) + 1, locked: false }
    } else if (placement.posKey !== null) {
      const [lo, hi] = keyRange(allowedInterval(date))
      if (placement.posKey < lo || placement.posKey > hi) {
        placement = { ...placement, posKey: null }
        positionReset = true
      }
    }
    // 写真：下書きの写真をこの思い出のものにし、外された写真は削除する（実際に残った写真だけを使う）
    const keptPhotoIds = await adoptPhotos(db, 'memory', id, input.photoIds, opts.draftId)
    const memory: Memory = {
      id,
      title: input.title.trim(),
      body: input.body,
      date,
      grade: input.grade,
      age: input.age.trim(),
      affiliations: dedupeStrings(input.affiliations),
      place: input.place.trim(),
      placement,
      coverPhotoId: input.coverPhotoId && keptPhotoIds.includes(input.coverPhotoId) ? input.coverPhotoId : null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    await db.memories.put(memory)

    // 曲との関連（同じ曲は1つの思い出に1回まで。入力中に削除された曲は外す）
    const oldSongLinks = await db.memoryMusic.where('memoryId').equals(id).toArray()
    const existingMusic = new Set(
      (await db.music.bulkGet(input.songs.map((s) => s.musicId))).filter((m) => m !== undefined).map((m) => m.id),
    )
    const seenMusic = new Set<string>()
    const songLinks: MemoryMusic[] = []
    input.songs.forEach((s) => {
      if (seenMusic.has(s.musicId) || !existingMusic.has(s.musicId)) return
      seenMusic.add(s.musicId)
      const old = oldSongLinks.find((l) => l.musicId === s.musicId)
      songLinks.push({
        id: old?.id ?? newId(),
        memoryId: id,
        musicId: s.musicId,
        order: songLinks.length,
        createdAt: old?.createdAt ?? now,
      })
    })
    await db.memoryMusic.bulkDelete(oldSongLinks.filter((l) => !seenMusic.has(l.musicId)).map((l) => l.id))
    await db.memoryMusic.bulkPut(songLinks)

    // グループとの関連（入力中に削除されたグループは外す）
    const oldGroupLinks = await db.memoryGroups.where('memoryId').equals(id).toArray()
    const groupIds = (await db.groups.bulkGet([...new Set(input.groupIds)]))
      .filter((g) => g !== undefined)
      .map((g) => g.id)
    await db.memoryGroups.bulkDelete(oldGroupLinks.filter((l) => !groupIds.includes(l.groupId)).map((l) => l.id))
    await db.memoryGroups.bulkPut(
      groupIds.map((groupId) => {
        const old = oldGroupLinks.find((l) => l.groupId === groupId)
        return { id: old?.id ?? newId(), memoryId: id, groupId, createdAt: old?.createdAt ?? now }
      }),
    )

    if (opts.removeRelationIds?.length) await db.relations.bulkDelete(opts.removeRelationIds)
    if (opts.draftId) await db.drafts.delete(opts.draftId)
    await markChanged(db)
  })
  return { id, positionReset }
}

/** 写真の所有者と並び順を確定させ、外された写真（とそのデータ）を削除する */
async function adoptPhotos(
  db: ArchiveDB,
  ownerType: Exclude<PhotoOwnerType, 'draft'>,
  ownerId: string,
  photoIds: string[],
  draftId?: string,
): Promise<string[]> {
  const current = await db.photos.where('[ownerType+ownerId]').equals([ownerType, ownerId]).toArray()
  const drafted = draftId ? await db.photos.where('[ownerType+ownerId]').equals(['draft', draftId]).toArray() : []
  const candidates = new Map([...current, ...drafted].map((p) => [p.id, p]))
  const keep: Photo[] = []
  photoIds.forEach((pid) => {
    const p = candidates.get(pid)
    if (p) keep.push({ ...p, ownerType, ownerId, order: keep.length })
  })
  const keepIds = new Set(keep.map((p) => p.id))
  const removed = [...candidates.values()].filter((p) => !keepIds.has(p.id)).map((p) => p.id)
  await db.photos.bulkDelete(removed)
  await db.photos.bulkPut(keep)
  // 最近削除した記録・以前の内容が参照している写真のデータは残す
  await releasePhotoData(db, removed)
  return keep.map((p) => p.id)
}

/** 思い出を削除する（写真・前後関係とともに、最近削除した記録に30日間残す）。最近削除した記録の ID を返す */
export async function deleteMemory(db: ArchiveDB, id: string): Promise<string | null> {
  return db.transaction('rw', [...db.dataTables, db.photoData, db.settings, db.trash, db.history], async () => {
    const entry = await captureTrash(db, aggKey('m', id), 'local')
    await db.memoryMusic.where('memoryId').equals(id).delete()
    await db.memoryGroups.where('memoryId').equals(id).delete()
    await db.relations.where('aId').equals(id).delete()
    await db.relations.where('bId').equals(id).delete()
    const photoIds = (await db.photos.where('[ownerType+ownerId]').equals(['memory', id]).toArray()).map((p) => p.id)
    await db.photos.bulkDelete(photoIds)
    await releasePhotoData(db, photoIds)
    await db.memories.delete(id)
    await markChanged(db)
    return entry?.id ?? null
  })
}

export async function setPlacements(db: ArchiveDB, updates: PlacementUpdate[]): Promise<void> {
  if (!updates.length) return
  await db.transaction('rw', [db.memories, db.settings], async () => {
    const now = nowIso()
    for (const u of updates) {
      const m = await db.memories.get(u.id)
      if (!m) throw new Error('移動しようとした記録が見つかりません')
      await db.memories.put({ ...m, placement: u.placement, updatedAt: now })
    }
    await markChanged(db)
  })
}

/** ロックする。自動配置のままなら現在の位置で固定する。 */
export async function setLocked(db: ArchiveDB, id: string, locked: boolean, currentKey?: number): Promise<void> {
  await db.transaction('rw', [db.memories, db.settings], async () => {
    const m = await db.memories.get(id)
    if (!m) return
    const posKey = locked && m.placement.posKey === null && currentKey !== undefined ? currentKey : m.placement.posKey
    await db.memories.put({ ...m, placement: { ...m.placement, locked, posKey }, updatedAt: nowIso() })
    await markChanged(db)
  })
}

export async function addRelation(db: ArchiveDB, aId: string, bId: string, type: RelationType): Promise<OrderRelation> {
  const rel: OrderRelation = { id: newId(), aId, bId, type, createdAt: nowIso() }
  await db.transaction('rw', [db.relations, db.memories, db.settings], async () => {
    const [a, b] = await db.memories.bulkGet([aId, bId])
    if (!a || !b) throw new Error('関係を指定する記録が見つかりません')
    await db.relations.put(rel)
    await markChanged(db)
  })
  return rel
}

export async function removeRelation(db: ArchiveDB, id: string): Promise<void> {
  await db.transaction('rw', [db.relations, db.settings], async () => {
    await db.relations.delete(id)
    await markChanged(db)
  })
}

// ───────────────────────── 曲 ─────────────────────────

export interface MusicInput {
  title: string
  artist: string
  album: string
  source: Music['source']
  itunesTrackId: number | null
  artworkUrl: string | null
  trackViewUrl: string | null
  releaseDate: string | null
}

export async function saveMusic(db: ArchiveDB, input: MusicInput, id?: string): Promise<string> {
  const musicId = id ?? newId()
  const now = nowIso()
  await db.transaction('rw', [db.music, db.settings], async () => {
    const existing = id ? await db.music.get(id) : undefined
    if (id && !existing) throw new Error('曲が見つかりません')
    await db.music.put({
      id: musicId,
      title: input.title.trim(),
      artist: input.artist.trim(),
      album: input.album.trim(),
      source: input.source,
      itunesTrackId: input.itunesTrackId,
      artworkUrl: input.artworkUrl,
      trackViewUrl: input.trackViewUrl,
      releaseDate: input.releaseDate,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    })
    await markChanged(db)
  })
  return musicId
}

/**
 * 曲をまとめて登録する（一斉登録用。1つのトランザクションで行う）。
 * 同じ iTunes の曲、または曲名とアーティストが同じ曲がすでにあれば登録せず、その曲を使う。
 * folder を指定すると、登録した曲と登録済みだった曲を、入力の順にそのフォルダへ入れる。
 */
export async function addMusicBulk(
  db: ArchiveDB,
  inputs: MusicInput[],
  folder?: FolderTarget,
): Promise<{ added: number; skipped: number; musicIds: string[]; folderId: string | null }> {
  let added = 0
  let skipped = 0
  const musicIds: string[] = []
  let folderId: string | null = null
  await db.transaction('rw', [db.music, db.folders, db.settings], async () => {
    const existing = await db.music.toArray()
    const byTrack = new Map(existing.filter((m) => m.itunesTrackId !== null).map((m) => [m.itunesTrackId!, m.id]))
    const bySignature = new Map(existing.map((m) => [entryKey(m.title, m.artist), m.id]))
    const now = nowIso()
    const rows: Music[] = []
    for (const input of inputs) {
      if (!input.title.trim()) {
        skipped++
        continue
      }
      const sig = entryKey(input.title, input.artist)
      const same = (input.itunesTrackId !== null ? byTrack.get(input.itunesTrackId) : undefined) ?? bySignature.get(sig)
      if (same) {
        skipped++
        musicIds.push(same)
        continue
      }
      const id = newId()
      if (input.itunesTrackId !== null) byTrack.set(input.itunesTrackId, id)
      bySignature.set(sig, id)
      musicIds.push(id)
      rows.push({
        id,
        title: input.title.trim(),
        artist: input.artist.trim(),
        album: input.album.trim(),
        source: input.source,
        itunesTrackId: input.itunesTrackId,
        artworkUrl: input.artworkUrl,
        trackViewUrl: input.trackViewUrl,
        releaseDate: input.releaseDate,
        createdAt: now,
        updatedAt: now,
      })
    }
    await db.music.bulkAdd(rows)
    added = rows.length
    if (folder) folderId = await putIntoFolder(db, folder, musicIds, now)
    if (added || folder) await markChanged(db)
  })
  // 一覧に同じ曲が2回あっても、フォルダには1回だけ入る
  return { added, skipped, musicIds: appendUnique([], musicIds), folderId }
}

/** 検索結果から曲を登録する。同じ iTunes の曲がすでにあればそれを使う。 */
export async function addMusicFromSearch(db: ArchiveDB, input: MusicInput): Promise<{ id: string; existed: boolean }> {
  if (input.itunesTrackId !== null) {
    const existing = await db.music.where('itunesTrackId').equals(input.itunesTrackId).first()
    if (existing) return { id: existing.id, existed: true }
  }
  return { id: await saveMusic(db, input), existed: false }
}

/** 曲をアプリから削除する（使われていた思い出・フォルダの情報とともに、最近削除した記録に30日間残す）。最近削除した記録の ID を返す */
export async function deleteMusic(db: ArchiveDB, id: string): Promise<string | null> {
  return db.transaction('rw', [...db.dataTables, db.photoData, db.settings, db.trash, db.history], async () => {
    const entry = await captureTrash(db, aggKey('s', id), 'local')
    const users = (await db.memoryMusic.where('musicId').equals(id).toArray()).map((l) => l.memoryId)
    await db.memoryMusic.where('musicId').equals(id).delete()
    await touch(db.memories, users)
    // フォルダからも外す
    const folders = await db.folders.filter((f) => f.musicIds.includes(id)).toArray()
    const now = nowIso()
    await db.folders.bulkPut(folders.map((f) => ({ ...f, musicIds: f.musicIds.filter((x) => x !== id), updatedAt: now })))
    const photoIds = (await db.photos.where('[ownerType+ownerId]').equals(['music', id]).toArray()).map((p) => p.id)
    await db.photos.bulkDelete(photoIds)
    await releasePhotoData(db, photoIds)
    await db.music.delete(id)
    await markChanged(db)
    return entry?.id ?? null
  })
}

/**
 * 複数の曲をまとめてアプリから削除する（思い出との関連付けとフォルダからも外す。思い出は残る）。
 * 1曲ずつ最近削除した記録に残し、その ID を削除した順に返す（restoreDeletedMusic に渡す）。
 */
export async function deleteMusicMany(db: ArchiveDB, ids: string[]): Promise<string[]> {
  return db.transaction('rw', [...db.dataTables, db.photoData, db.settings, db.trash, db.history], async () => {
    const trashIds: string[] = []
    for (const id of new Set(ids)) {
      const trashId = await deleteMusic(db, id)
      if (trashId) trashIds.push(trashId)
    }
    return trashIds
  })
}

/**
 * まとめて削除した曲を、最近削除した記録から元に戻す。
 * 削除と逆の順に戻すことで、思い出・フォルダの中の位置が元どおりになる（その間に削除された思い出・フォルダには戻さない）。
 * 戻した曲の数と、戻せなかった理由を返す。
 */
export async function restoreDeletedMusic(db: ArchiveDB, trashIds: string[]): Promise<{ restored: number; failed: string[] }> {
  return db.transaction('rw', [...aggregateTables(db), db.photoData, db.trash, db.history, db.settings], async () => {
    let restored = 0
    const failed: string[] = []
    for (const id of [...trashIds].reverse()) {
      const result = await restoreFromTrash(db, id)
      if (result.ok) restored++
      else failed.push(result.reason)
    }
    return { restored, failed }
  })
}

/** 既存の思い出に曲を追加する（すでにあれば何もしない） */
export async function linkMusic(db: ArchiveDB, memoryId: string, musicId: string): Promise<{ added: boolean }> {
  let added = false
  await db.transaction('rw', [db.memoryMusic, db.memories, db.music, db.settings], async () => {
    const [memory, music] = await Promise.all([db.memories.get(memoryId), db.music.get(musicId)])
    if (!memory || !music) throw new Error('思い出または曲が見つかりません')
    const links = await db.memoryMusic.where('memoryId').equals(memoryId).toArray()
    if (links.some((l) => l.musicId === musicId)) return
    await db.memoryMusic.put({
      id: newId(),
      memoryId,
      musicId,
      order: links.length,
      createdAt: nowIso(),
    })
    await touch(db.memories, [memoryId])
    added = true
    await markChanged(db)
  })
  return { added }
}

/** 関連付けだけを解除する（曲と思い出は残る） */
export async function unlinkMusic(db: ArchiveDB, linkId: string): Promise<void> {
  await db.transaction('rw', [db.memoryMusic, db.memories, db.settings], async () => {
    const link = await db.memoryMusic.get(linkId)
    if (!link) return
    await db.memoryMusic.delete(linkId)
    const rest = (await db.memoryMusic.where('memoryId').equals(link.memoryId).toArray()).sort((a, b) => a.order - b.order)
    await db.memoryMusic.bulkPut(rest.map((l, i) => ({ ...l, order: i })))
    await touch(db.memories, [link.memoryId])
    await markChanged(db)
  })
}

/**
 * 1曲を複数の思い出から外す（曲と思い出は残る）。
 * その曲しか入っていない思い出は、曲が1つもなくなるため外さない（blocked に返す）。
 * 元に戻すときは、返した関連を restoreMusicLinks に渡す。
 */
export async function unlinkMusicFromMemories(
  db: ArchiveDB,
  musicId: string,
  memoryIds: string[],
): Promise<{ removed: MemoryMusic[]; blocked: string[] }> {
  const removed: MemoryMusic[] = []
  const blocked: string[] = []
  await db.transaction('rw', [db.memoryMusic, db.memories, db.settings], async () => {
    for (const memoryId of new Set(memoryIds)) {
      const links = (await db.memoryMusic.where('memoryId').equals(memoryId).toArray()).sort((a, b) => a.order - b.order)
      const link = links.find((l) => l.musicId === musicId)
      if (!link) continue
      if (links.length <= 1) {
        blocked.push(memoryId)
        continue
      }
      await db.memoryMusic.delete(link.id)
      await db.memoryMusic.bulkPut(links.filter((l) => l.id !== link.id).map((l, i) => ({ ...l, order: i })))
      removed.push(link)
    }
    await touch(
      db.memories,
      removed.map((l) => l.memoryId),
    )
    if (removed.length) await markChanged(db)
  })
  return { removed, blocked }
}

/** 外した関連を元の位置に戻す（元に戻す操作用。思い出か曲が削除されていれば戻さない） */
export async function restoreMusicLinks(db: ArchiveDB, links: MemoryMusic[]): Promise<void> {
  await db.transaction('rw', [db.memoryMusic, db.memories, db.music, db.settings], async () => {
    for (const link of links) {
      const [memory, music] = await Promise.all([db.memories.get(link.memoryId), db.music.get(link.musicId)])
      if (!memory || !music) continue
      const current = (await db.memoryMusic.where('memoryId').equals(link.memoryId).toArray()).sort((a, b) => a.order - b.order)
      if (current.some((l) => l.musicId === link.musicId)) continue
      current.splice(Math.min(link.order, current.length), 0, link)
      await db.memoryMusic.bulkPut(current.map((l, i) => ({ ...l, order: i })))
      await touch(db.memories, [link.memoryId])
    }
    await markChanged(db)
  })
}

// ───────────────────────── フォルダ ─────────────────────────

/** フォルダに入れる先（id があれば既存のフォルダ、なければ新しく作る） */
export interface FolderTarget {
  id?: string
  name: string
  source: Folder['source']
  sourceId: string | null
}

export function folderName(name: string): string {
  return name.trim().slice(0, 100) || '名前のないフォルダ'
}

function appendUnique(list: string[], ids: string[]): string[] {
  const seen = new Set(list)
  const out = [...list]
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

/** トランザクションの中で呼ぶ。既存のフォルダなら末尾に追加（すでに入っている曲はそのまま） */
async function putIntoFolder(db: ArchiveDB, target: FolderTarget, musicIds: string[], now: string): Promise<string> {
  const existing = target.id ? await db.folders.get(target.id) : undefined
  if (existing) {
    await db.folders.put({ ...existing, musicIds: appendUnique(existing.musicIds, musicIds), updatedAt: now })
    return existing.id
  }
  const id = newId()
  await db.folders.put({
    id,
    name: folderName(target.name),
    source: target.source,
    sourceId: target.sourceId,
    musicIds: appendUnique([], musicIds),
    createdAt: now,
    updatedAt: now,
  })
  return id
}

export async function createFolder(db: ArchiveDB, name: string, musicIds: string[] = []): Promise<string> {
  let id = ''
  await db.transaction('rw', [db.folders, db.music, db.settings], async () => {
    const valid = (await db.music.bulkGet(musicIds)).filter((m) => m !== undefined).map((m) => m.id)
    id = await putIntoFolder(db, { name, source: 'manual', sourceId: null }, valid, nowIso())
    await markChanged(db)
  })
  return id
}

export async function renameFolder(db: ArchiveDB, id: string, name: string): Promise<void> {
  await db.transaction('rw', [db.folders, db.settings], async () => {
    const folder = await db.folders.get(id)
    if (!folder) throw new Error('フォルダが見つかりません')
    await db.folders.put({ ...folder, name: folderName(name), updatedAt: nowIso() })
    await markChanged(db)
  })
}

/** フォルダだけを削除する（中の曲は残る。フォルダは最近削除した記録に30日間残す）。最近削除した記録の ID を返す */
export async function deleteFolder(db: ArchiveDB, id: string): Promise<string | null> {
  return db.transaction('rw', [db.folders, db.settings, db.trash], async () => {
    const entry = await captureTrash(db, aggKey('f', id), 'local')
    await db.folders.delete(id)
    await markChanged(db)
    return entry?.id ?? null
  })
}

export async function addToFolder(db: ArchiveDB, folderId: string, musicIds: string[]): Promise<void> {
  await db.transaction('rw', [db.folders, db.music, db.settings], async () => {
    if (!(await db.folders.get(folderId))) throw new Error('フォルダが見つかりません')
    const valid = (await db.music.bulkGet(musicIds)).filter((m) => m !== undefined).map((m) => m.id)
    await putIntoFolder(db, { id: folderId, name: '', source: 'manual', sourceId: null }, valid, nowIso())
    await markChanged(db)
  })
}

/** フォルダから曲を外す（曲は残る）。元に戻せるよう、外した位置を返す */
export async function removeFromFolder(db: ArchiveDB, folderId: string, musicId: string): Promise<number> {
  let index = -1
  await db.transaction('rw', [db.folders, db.settings], async () => {
    const folder = await db.folders.get(folderId)
    if (!folder) return
    index = folder.musicIds.indexOf(musicId)
    if (index < 0) return
    await db.folders.put({ ...folder, musicIds: folder.musicIds.filter((x) => x !== musicId), updatedAt: nowIso() })
    await markChanged(db)
  })
  return index
}

/** フォルダから複数の曲を外す（曲は残る）。元に戻せるよう、外した曲と元の位置を返す */
export async function removeManyFromFolder(
  db: ArchiveDB,
  folderId: string,
  musicIds: string[],
): Promise<{ musicId: string; index: number }[]> {
  const removed: { musicId: string; index: number }[] = []
  await db.transaction('rw', [db.folders, db.settings], async () => {
    const folder = await db.folders.get(folderId)
    if (!folder) return
    const target = new Set(musicIds)
    folder.musicIds.forEach((musicId, index) => {
      if (target.has(musicId)) removed.push({ musicId, index })
    })
    if (!removed.length) return
    await db.folders.put({ ...folder, musicIds: folder.musicIds.filter((id) => !target.has(id)), updatedAt: nowIso() })
    await markChanged(db)
  })
  return removed
}

/** 外した曲をまとめて元の位置に戻す（元に戻す操作用。削除された曲は戻さない） */
export async function reinsertManyIntoFolder(db: ArchiveDB, folderId: string, removed: { musicId: string; index: number }[]): Promise<void> {
  await db.transaction('rw', [db.folders, db.music, db.settings], async () => {
    const folder = await db.folders.get(folderId)
    if (!folder) return
    const next = [...folder.musicIds]
    for (const { musicId, index } of [...removed].sort((a, b) => a.index - b.index)) {
      if (next.includes(musicId) || !(await db.music.get(musicId))) continue
      next.splice(Math.max(0, Math.min(index, next.length)), 0, musicId)
    }
    if (next.length === folder.musicIds.length) return
    await db.folders.put({ ...folder, musicIds: next, updatedAt: nowIso() })
    await markChanged(db)
  })
}

/** 外した曲を元の位置に戻す（元に戻す操作用） */
export async function reinsertIntoFolder(db: ArchiveDB, folderId: string, musicId: string, index: number): Promise<void> {
  await db.transaction('rw', [db.folders, db.music, db.settings], async () => {
    const folder = await db.folders.get(folderId)
    if (!folder || folder.musicIds.includes(musicId) || !(await db.music.get(musicId))) return
    const next = [...folder.musicIds]
    next.splice(Math.max(0, Math.min(index, next.length)), 0, musicId)
    await db.folders.put({ ...folder, musicIds: next, updatedAt: nowIso() })
    await markChanged(db)
  })
}

// ───────────────────────── 期間グループ ─────────────────────────

export interface GroupInput {
  name: string
  description: string
  date: FuzzyDate | null
  frameMode: FrameMode
  /** 0枚または1枚（グループ写真） */
  photoIds: string[]
}

export async function saveGroup(
  db: ArchiveDB,
  input: GroupInput,
  opts: { id?: string; draftId?: string; memberIds?: string[]; expectHash?: string; overwrite?: boolean } = {},
): Promise<string> {
  const id = opts.id ?? newId()
  const now = nowIso()
  await db.transaction('rw', [...db.dataTables, db.photoData, db.drafts, db.settings, db.trash, db.history], async () => {
    const existing = opts.id ? await db.groups.get(opts.id) : undefined
    if (opts.id && !existing) throw new Error('グループが見つかりません（削除された可能性があります）')
    if (opts.id) await guardEdit(db, 'g', opts.id, opts, now)
    const keptPhotoIds = await adoptPhotos(db, 'group', id, input.photoIds.slice(0, 1), opts.draftId)
    const group: PeriodGroup = {
      id,
      name: input.name.trim(),
      description: input.description,
      date: input.date ? normalizeFuzzyDate(input.date) : null,
      coverPhotoId: keptPhotoIds[0] ?? null,
      frameMode: input.frameMode,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    await db.groups.put(group)
    if (opts.memberIds) await addMembersInTx(db, id, opts.memberIds)
    if (opts.draftId) await db.drafts.delete(opts.draftId)
    await markChanged(db)
  })
  return id
}

async function addMembersInTx(db: ArchiveDB, groupId: string, memoryIds: string[]): Promise<number> {
  const existing = new Set((await db.memoryGroups.where('groupId').equals(groupId).toArray()).map((l) => l.memoryId))
  const memories = await db.memories.bulkGet(memoryIds)
  const toAdd: MemoryGroup[] = []
  memoryIds.forEach((memoryId, i) => {
    if (!memories[i] || existing.has(memoryId)) return
    existing.add(memoryId)
    toAdd.push({ id: newId(), memoryId, groupId, createdAt: nowIso() })
  })
  await db.memoryGroups.bulkPut(toAdd)
  await touch(
    db.memories,
    toAdd.map((l) => l.memoryId),
  )
  return toAdd.length
}

export async function addGroupMembers(db: ArchiveDB, groupId: string, memoryIds: string[]): Promise<number> {
  let added = 0
  await db.transaction('rw', [db.memoryGroups, db.memories, db.groups, db.settings], async () => {
    if (!(await db.groups.get(groupId))) throw new Error('グループが見つかりません')
    added = await addMembersInTx(db, groupId, memoryIds)
    await markChanged(db)
  })
  return added
}

/** 所属だけを解除する（思い出とグループは残る） */
export async function removeGroupMember(db: ArchiveDB, groupId: string, memoryId: string): Promise<void> {
  await db.transaction('rw', [db.memoryGroups, db.memories, db.settings], async () => {
    const removed = await db.memoryGroups.where('[memoryId+groupId]').equals([memoryId, groupId]).delete()
    if (removed) await touch(db.memories, [memoryId])
    await markChanged(db)
  })
}

/** 期間グループを削除する（思い出は残る。グループは所属とともに最近削除した記録に30日間残す）。最近削除した記録の ID を返す */
export async function deleteGroup(db: ArchiveDB, id: string): Promise<string | null> {
  return db.transaction('rw', [...db.dataTables, db.photoData, db.settings, db.trash, db.history], async () => {
    const entry = await captureTrash(db, aggKey('g', id), 'local')
    const members = (await db.memoryGroups.where('groupId').equals(id).toArray()).map((l) => l.memoryId)
    await db.memoryGroups.where('groupId').equals(id).delete()
    await touch(db.memories, members)
    const photoIds = (await db.photos.where('[ownerType+ownerId]').equals(['group', id]).toArray()).map((p) => p.id)
    await db.photos.bulkDelete(photoIds)
    await releasePhotoData(db, photoIds)
    await db.groups.delete(id)
    await markChanged(db)
    return entry?.id ?? null
  })
}

// ───────────────────────── 写真 ─────────────────────────

export interface ProcessedImage {
  full: ArrayBuffer
  thumb: ArrayBuffer
  width: number
  height: number
}

/** 写真を保存する（下書き中は ownerType='draft'、ownerId=下書きID） */
export async function addPhoto(
  db: ArchiveDB,
  ownerType: PhotoOwnerType,
  ownerId: string,
  image: ProcessedImage,
): Promise<Photo> {
  const photo: Photo = {
    id: newId(),
    ownerType,
    ownerId,
    order: 0,
    width: image.width,
    height: image.height,
    bytes: image.full.byteLength,
    thumbBytes: image.thumb.byteLength,
    createdAt: nowIso(),
  }
  await db.transaction('rw', [db.photos, db.photoData], async () => {
    photo.order = await db.photos.where('[ownerType+ownerId]').equals([ownerType, ownerId]).count()
    await db.photoData.put({ id: photo.id, full: image.full, thumb: image.thumb })
    await db.photos.put(photo)
  })
  return photo
}

/** 所有者の写真をこの並びに確定させる（外した写真は削除）。曲のジャケット画像などに使う。 */
export async function setOwnerPhotos(
  db: ArchiveDB,
  ownerType: Exclude<PhotoOwnerType, 'draft'>,
  ownerId: string,
  photoIds: string[],
): Promise<void> {
  await db.transaction('rw', [db.photos, db.photoData, db.settings, db.trash, db.history, db.memories, db.music, db.groups], async () => {
    await adoptPhotos(db, ownerType, ownerId, photoIds)
    const owner = { memory: db.memories, music: db.music, group: db.groups }[ownerType]
    await touch(owner, [ownerId])
    await markChanged(db)
  })
}

export async function getPhotoData(db: ArchiveDB, id: string): Promise<PhotoData | undefined> {
  return db.photoData.get(id)
}

// ───────────────────────── 下書き ─────────────────────────

export async function saveDraft(db: ArchiveDB, draft: Omit<Draft, 'updatedAt'>): Promise<void> {
  await db.drafts.put({ ...draft, updatedAt: nowIso() })
}

export async function getDraft(db: ArchiveDB, id: string): Promise<Draft | undefined> {
  return db.drafts.get(id)
}

/** 下書きを破棄する（下書き中に追加した写真も削除） */
export async function discardDraft(db: ArchiveDB, id: string): Promise<void> {
  await db.transaction('rw', [db.drafts, db.photos, db.photoData], async () => {
    const photoIds = (await db.photos.where('[ownerType+ownerId]').equals(['draft', id]).toArray()).map((p) => p.id)
    await db.photos.bulkDelete(photoIds)
    await db.photoData.bulkDelete(photoIds)
    await db.drafts.delete(id)
  })
}

// ───────────────────────── 整合性の維持 ─────────────────────────

/**
 * 参照先のないデータを掃除する（起動時に実行）。
 * 例：復元の途中で失敗して残った写真データ、破棄されなかった下書きの写真。
 */
export async function cleanupOrphans(db: ArchiveDB, now = Date.now()): Promise<number> {
  let removed = 0
  await db.transaction('rw', [...db.dataTables, db.photoData, db.drafts, db.trash, db.history], async () => {
    const [memories, music, groups, allDrafts, photos] = await Promise.all([
      db.memories.toCollection().primaryKeys(),
      db.music.toCollection().primaryKeys(),
      db.groups.toCollection().primaryKeys(),
      db.drafts.toCollection().primaryKeys(),
      db.photos.toArray(),
    ])
    // 編集対象が削除済みの下書きは不要
    const memorySetForDrafts = new Set(memories)
    const groupSetForDrafts = new Set(groups)
    const staleDrafts = allDrafts.filter((id) => {
      const m = /^memory:edit:(.+)$/.exec(id)
      if (m) return !memorySetForDrafts.has(m[1])
      const g = /^group:edit:(.+)$/.exec(id)
      if (g) return !groupSetForDrafts.has(g[1])
      return false
    })
    await db.drafts.bulkDelete(staleDrafts)
    const drafts = allDrafts.filter((id) => !staleDrafts.includes(id))
    const owners: Record<PhotoOwnerType, Set<string>> = {
      memory: new Set(memories),
      music: new Set(music),
      group: new Set(groups),
      draft: new Set(drafts),
    }
    const DAY = 86_400_000
    const staleDraftSet = new Set(staleDrafts)
    const orphanPhotos = photos.filter(
      (p) =>
        !owners[p.ownerType]?.has(p.ownerId) &&
        (p.ownerType !== 'draft' || staleDraftSet.has(p.ownerId) || now - Date.parse(p.createdAt) > DAY),
    )
    await db.photos.bulkDelete(orphanPhotos.map((p) => p.id))
    // 最近削除した記録・以前の内容が参照している写真のデータも残す
    const livePhotoIds = new Set([...photos.filter((p) => !orphanPhotos.includes(p)).map((p) => p.id), ...(await retainedPhotoIds(db))])
    const dataIds = await db.photoData.toCollection().primaryKeys()
    const orphanData = dataIds.filter((id) => !livePhotoIds.has(id))
    await db.photoData.bulkDelete(orphanData)

    const memorySet = owners.memory
    const badSongLinks = (await db.memoryMusic.toArray()).filter((l) => !memorySet.has(l.memoryId) || !owners.music.has(l.musicId))
    await db.memoryMusic.bulkDelete(badSongLinks.map((l) => l.id))
    const badGroupLinks = (await db.memoryGroups.toArray()).filter((l) => !memorySet.has(l.memoryId) || !owners.group.has(l.groupId))
    await db.memoryGroups.bulkDelete(badGroupLinks.map((l) => l.id))
    const badRelations = (await db.relations.toArray()).filter((r) => !memorySet.has(r.aId) || !memorySet.has(r.bId))
    await db.relations.bulkDelete(badRelations.map((r) => r.id))
    removed =
      staleDrafts.length + orphanPhotos.length + orphanData.length + badSongLinks.length + badGroupLinks.length + badRelations.length
  })
  return removed
}

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const v of values.map((x) => x.trim()).filter(Boolean)) {
    if (!seen.has(v)) {
      seen.add(v)
      result.push(v)
    }
  }
  return result
}
