/**
 * 最近削除した記録（trash）と、以前の内容（history）。どちらも30日間この端末に残す。
 *
 * 写真のデータ（photoData）は複製せず、そのまま残して ID で参照する（photoIds）。
 * 写真のデータは、写真の情報・最近削除した記録・以前の内容のどれからも参照されなくなったときに消す
 * （releasePhotoData）。
 */
import {
  type Aggregate,
  aggregatePhotoIds,
  aggregateTables,
  aggregateTitle,
  type AggKind,
  readAggregate,
  writeAggregate,
} from './aggregates'
import { type ArchiveDB, newId, nowIso } from './db'
import type { OrderRelation } from '../domain/types'

/** 残す日数 */
export const KEEP_DAYS = 30
const DAY = 86_400_000

export type TrashKind = Exclude<AggKind, 'r'>
/** local：この端末で削除／remote：ほかの端末で削除／restore：上書きの復元で外れた／merged：重複していた曲をまとめた */
export type TrashOrigin = 'local' | 'remote' | 'restore' | 'merged'

/** 戻すときに、ほかの記録とのつながりも戻すための情報 */
export interface TrashUsage {
  /** 思い出：一緒に外れた前後関係 */
  relations?: OrderRelation[]
  /** 曲：使われていた思い出と並び順 */
  songLinks?: { id: string; memoryId: string; order: number; createdAt: string }[]
  /** 曲：入っていたフォルダと位置 */
  folders?: { folderId: string; index: number }[]
  /** グループ：所属していた思い出 */
  members?: { id: string; memoryId: string; createdAt: string }[]
}

export interface TrashEntry {
  id: string
  /** まとまりのキー（m:<id> など） */
  key: string
  kind: TrashKind
  title: string
  deletedAt: string
  origin: TrashOrigin
  data: Aggregate
  usage: TrashUsage
  photoIds: string[]
}

/** conflict：ほかの端末の変更と重なって負けた／overwrite：編集画面で上書きした／restored：以前の内容に戻す前の内容 */
export type HistoryReason = 'conflict' | 'overwrite' | 'restored'

export interface HistoryEntry {
  id: string
  key: string
  kind: AggKind
  title: string
  savedAt: string
  reason: HistoryReason
  data: Aggregate
  photoIds: string[]
}

export type RestoreResult = { ok: true; key: string } | { ok: false; reason: string }

/** 写真のデータを消す処理のトランザクションに含めるテーブル */
export function photoRefTables(db: ArchiveDB) {
  return [db.photos, db.photoData, db.trash, db.history]
}

/**
 * どこからも参照されなくなった写真のデータを消す（トランザクションの中で呼ぶ）。
 * 写真の情報・最近削除した記録・以前の内容のどれかから参照されていれば残す。
 */
export async function releasePhotoData(db: ArchiveDB, ids: string[]): Promise<number> {
  const unique = [...new Set(ids)]
  if (!unique.length) return 0
  const [metas, inTrash, inHistory] = await Promise.all([
    db.photos.bulkGet(unique),
    db.trash.where('photoIds').anyOf(unique).keys(),
    db.history.where('photoIds').anyOf(unique).keys(),
  ])
  const referenced = new Set<string>([...inTrash, ...inHistory].map(String))
  metas.forEach((m, i) => {
    if (m) referenced.add(unique[i])
  })
  const free = unique.filter((id) => !referenced.has(id))
  await db.photoData.bulkDelete(free)
  return free.length
}

/** 最近削除した記録・以前の内容から参照されている写真の ID */
export async function retainedPhotoIds(db: ArchiveDB): Promise<Set<string>> {
  const [a, b] = await Promise.all([db.trash.orderBy('photoIds').uniqueKeys(), db.history.orderBy('photoIds').uniqueKeys()])
  return new Set([...a, ...b].map(String))
}

async function markChanged(db: ArchiveDB) {
  await db.settings.put({ key: 'lastChangeAt', value: nowIso() })
}

// ───────────────────────── 最近削除した記録 ─────────────────────────

async function usageOf(db: ArchiveDB, data: Aggregate): Promise<TrashUsage> {
  switch (data.kind) {
    case 'm': {
      const id = data.memory.id
      const [a, b] = await Promise.all([
        db.relations.where('aId').equals(id).toArray(),
        db.relations.where('bId').equals(id).toArray(),
      ])
      const relations = new Map([...a, ...b].map((r) => [r.id, r]))
      return { relations: [...relations.values()] }
    }
    case 's': {
      const id = data.music.id
      const [links, folders] = await Promise.all([
        db.memoryMusic.where('musicId').equals(id).toArray(),
        db.folders.filter((f) => f.musicIds.includes(id)).toArray(),
      ])
      // 戻すときは「その思い出の中の何番目か」として使うため、並び順の値ではなく、いまの位置を記録する
      // （並び順の値には削除の跡の欠けがあり、続けて削除した曲を逆の順に戻すと位置がずれるため）
      const positions = new Map<string, number>()
      for (const l of links) {
        const siblings = (await db.memoryMusic.where('memoryId').equals(l.memoryId).toArray()).sort((a, b) => a.order - b.order)
        positions.set(l.id, siblings.findIndex((x) => x.id === l.id))
      }
      return {
        songLinks: links.map((l) => ({ id: l.id, memoryId: l.memoryId, order: positions.get(l.id) ?? l.order, createdAt: l.createdAt })),
        folders: folders.map((f) => ({ folderId: f.id, index: f.musicIds.indexOf(id) })),
      }
    }
    case 'g': {
      const members = await db.memoryGroups.where('groupId').equals(data.group.id).toArray()
      return { members: members.map((l) => ({ id: l.id, memoryId: l.memoryId, createdAt: l.createdAt })) }
    }
    default:
      return {}
  }
}

/**
 * 削除する前に、まとまりを写真ごと最近削除した記録に移す（トランザクションの中で、削除より先に呼ぶ）。
 * 必要なテーブル：aggregateTables・trash。前後関係のまとまりは対象外。
 */
export async function captureTrash(
  db: ArchiveDB,
  key: string,
  origin: TrashOrigin,
  now = nowIso(),
): Promise<TrashEntry | undefined> {
  const data = await readAggregate(db, key)
  if (!data || data.kind === 'r') return undefined
  const entry: TrashEntry = {
    id: newId(),
    key,
    kind: data.kind,
    title: aggregateTitle(data),
    deletedAt: now,
    origin,
    data,
    usage: await usageOf(db, data),
    photoIds: aggregatePhotoIds(data),
  }
  await db.trash.put(entry)
  return entry
}

/** 戻す前に、なくなった曲・グループへの参照や、データのない写真を外す */
async function prepareForRestore(db: ArchiveDB, data: Aggregate): Promise<Aggregate> {
  const hasData = async (ids: string[]) => {
    const rows = await db.photoData.bulkGet(ids)
    return new Set(ids.filter((_, i) => rows[i] !== undefined))
  }
  switch (data.kind) {
    case 'm': {
      const [music, groups, photoOk] = await Promise.all([
        db.music.bulkGet(data.songs.map((l) => l.musicId)),
        db.groups.bulkGet(data.groups.map((l) => l.groupId)),
        hasData(data.photos.map((p) => p.id)),
      ])
      const songs = data.songs.filter((_, i) => music[i] !== undefined).map((l, order) => ({ ...l, order }))
      const photos = data.photos.filter((p) => photoOk.has(p.id)).map((p, order) => ({ ...p, order }))
      const cover = data.memory.coverPhotoId
      return {
        ...data,
        memory: { ...data.memory, coverPhotoId: cover && photos.some((p) => p.id === cover) ? cover : null },
        songs,
        groups: data.groups.filter((_, i) => groups[i] !== undefined),
        photos,
      }
    }
    case 's':
    case 'g': {
      const photoOk = await hasData(data.photos.map((p) => p.id))
      const photos = data.photos.filter((p) => photoOk.has(p.id)).map((p, order) => ({ ...p, order }))
      if (data.kind === 's') return { ...data, photos }
      const cover = data.group.coverPhotoId
      return {
        ...data,
        group: { ...data.group, coverPhotoId: cover && photos.some((p) => p.id === cover) ? cover : null },
        photos,
      }
    }
    case 'f': {
      const music = await db.music.bulkGet(data.folder.musicIds)
      return { ...data, folder: { ...data.folder, musicIds: data.folder.musicIds.filter((_, i) => music[i] !== undefined) } }
    }
    default:
      return data
  }
}

/** 一緒に外れたつながり（前後関係・曲の使われ先・グループの所属）を、相手が残っていれば戻す */
async function reapplyUsage(db: ArchiveDB, entry: TrashEntry, now: string) {
  const { usage } = entry
  for (const r of usage.relations ?? []) {
    const [a, b, same] = await Promise.all([db.memories.get(r.aId), db.memories.get(r.bId), db.relations.get(r.id)])
    if (!a || !b || same) continue
    const existing = await db.relations.where('aId').anyOf([r.aId, r.bId]).toArray()
    const duplicate = existing.some(
      (x) => (x.aId === r.aId && x.bId === r.bId) || (x.aId === r.bId && x.bId === r.aId),
    )
    if (!duplicate) await db.relations.put(r)
  }
  if (entry.data.kind === 's') {
    const musicId = entry.data.music.id
    for (const link of usage.songLinks ?? []) {
      if (!(await db.memories.get(link.memoryId))) continue
      const current = (await db.memoryMusic.where('memoryId').equals(link.memoryId).toArray()).sort((a, b) => a.order - b.order)
      if (current.some((l) => l.musicId === musicId)) continue
      const taken = await db.memoryMusic.get(link.id)
      const restored = { id: taken ? newId() : link.id, memoryId: link.memoryId, musicId, order: 0, createdAt: link.createdAt }
      current.splice(Math.min(Math.max(0, link.order), current.length), 0, restored)
      await db.memoryMusic.bulkPut(current.map((l, order) => ({ ...l, order })))
    }
    for (const place of usage.folders ?? []) {
      const folder = await db.folders.get(place.folderId)
      if (!folder || folder.musicIds.includes(musicId)) continue
      const musicIds = [...folder.musicIds]
      musicIds.splice(Math.min(Math.max(0, place.index), musicIds.length), 0, musicId)
      await db.folders.put({ ...folder, musicIds, updatedAt: now })
    }
  }
  if (entry.data.kind === 'g') {
    const groupId = entry.data.group.id
    for (const m of usage.members ?? []) {
      if (!(await db.memories.get(m.memoryId))) continue
      const exists = await db.memoryGroups.where('[memoryId+groupId]').equals([m.memoryId, groupId]).first()
      if (exists) continue
      const taken = await db.memoryGroups.get(m.id)
      await db.memoryGroups.put({ id: taken ? newId() : m.id, memoryId: m.memoryId, groupId, createdAt: m.createdAt })
    }
  }
}

/** 最近削除した記録から元に戻す */
export async function restoreFromTrash(db: ArchiveDB, entryId: string): Promise<RestoreResult> {
  return db.transaction('rw', [...aggregateTables(db), db.photoData, db.trash, db.history, db.settings], async () => {
    const entry = await db.trash.get(entryId)
    if (!entry) return { ok: false, reason: 'すでに戻したか、完全に削除されています' }
    if (await readAggregate(db, entry.key)) {
      return { ok: false, reason: 'この記録はすでにあります（ほかの端末で戻された可能性があります）' }
    }
    // 同じ iTunes の曲が2つにならないようにする
    if (entry.data.kind === 's' && entry.data.music.itunesTrackId !== null) {
      const twin = await db.music.where('itunesTrackId').equals(entry.data.music.itunesTrackId).first()
      if (twin) return { ok: false, reason: '同じ曲がすでに登録されているため、戻せません' }
    }
    const now = nowIso()
    await writeAggregate(db, await prepareForRestore(db, entry.data))
    await reapplyUsage(db, entry, now)
    await db.trash.delete(entryId)
    await markChanged(db)
    return { ok: true, key: entry.key }
  })
}

/** 最近削除した記録を完全に削除する（ids を省略するとすべて） */
export async function deleteTrashEntries(db: ArchiveDB, ids?: string[]): Promise<void> {
  await db.transaction('rw', photoRefTables(db), async () => {
    const entries = ids ? (await db.trash.bulkGet(ids)).filter((e) => e !== undefined) : await db.trash.toArray()
    await db.trash.bulkDelete(entries.map((e) => e.id))
    await releasePhotoData(
      db,
      entries.flatMap((e) => e.photoIds),
    )
  })
}

// ───────────────────────── 以前の内容 ─────────────────────────

export function historyEntryOf(data: Aggregate, key: string, reason: HistoryReason, now = nowIso()): HistoryEntry {
  return {
    id: newId(),
    key,
    kind: data.kind,
    title: aggregateTitle(data),
    savedAt: now,
    reason,
    data,
    photoIds: aggregatePhotoIds(data),
  }
}

/** いまの内容を以前の内容に残す（トランザクションの中で呼ぶ）。前後関係は対象外 */
export async function captureHistory(
  db: ArchiveDB,
  key: string,
  reason: HistoryReason,
  now = nowIso(),
): Promise<HistoryEntry | undefined> {
  const data = await readAggregate(db, key)
  if (!data || data.kind === 'r') return undefined
  const entry = historyEntryOf(data, key, reason, now)
  await db.history.put(entry)
  return entry
}

/** 以前の内容に戻す（戻す前の内容も以前の内容に残す） */
export async function restoreFromHistory(db: ArchiveDB, entryId: string): Promise<RestoreResult> {
  return db.transaction('rw', [...aggregateTables(db), db.photoData, db.trash, db.history, db.settings], async () => {
    const entry = await db.history.get(entryId)
    if (!entry) return { ok: false, reason: 'この内容はもう残っていません' }
    const now = nowIso()
    await captureHistory(db, entry.key, 'restored', now)
    const removed = await writeAggregate(db, await prepareForRestore(db, entry.data))
    await db.history.delete(entryId)
    await releasePhotoData(db, removed)
    await markChanged(db)
    return { ok: true, key: entry.key }
  })
}

export async function deleteHistoryEntries(db: ArchiveDB, ids?: string[]): Promise<void> {
  await db.transaction('rw', photoRefTables(db), async () => {
    const entries = ids ? (await db.history.bulkGet(ids)).filter((e) => e !== undefined) : await db.history.toArray()
    await db.history.bulkDelete(entries.map((e) => e.id))
    await releasePhotoData(
      db,
      entries.flatMap((e) => e.photoIds),
    )
  })
}

// ───────────────────────── 期限切れの掃除 ─────────────────────────

/** 30日を過ぎた最近削除した記録・以前の内容を消す（起動時に実行） */
export async function purgeExpired(db: ArchiveDB, nowMs = Date.now()): Promise<number> {
  const cutoff = new Date(nowMs - KEEP_DAYS * DAY).toISOString()
  return db.transaction('rw', photoRefTables(db), async () => {
    const [trash, history] = await Promise.all([
      db.trash.where('deletedAt').below(cutoff).toArray(),
      db.history.where('savedAt').below(cutoff).toArray(),
    ])
    await db.trash.bulkDelete(trash.map((e) => e.id))
    await db.history.bulkDelete(history.map((e) => e.id))
    await releasePhotoData(
      db,
      [...trash, ...history].flatMap((e) => e.photoIds),
    )
    return trash.length + history.length
  })
}
