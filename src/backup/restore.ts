/**
 * バックアップからの復元。
 *
 * 1. readBackupFiles … ZIP を読み込み、形式・SHA-256・データ構造を検証し、参照の不整合を取り除く
 * 2. planImport      … 上書き／追加の結果を計算する（DB を変更しない純粋な処理）
 * 3. applyImport     … 写真データを書き込んでから、メタデータを1つのトランザクションで置き換える
 *
 * どの段階で失敗しても、既存のデータは変更されない。
 */
import { unzipSync } from 'fflate'
import { buildAggregates } from '../db/aggregates'
import type { ArchiveDB } from '../db/db'
import { loadSnapshot } from '../db/repo'
import { captureTrash, retainedPhotoIds } from '../db/trash'
import { stableStringify } from '../domain/hash'
import { computeLayout } from '../domain/layout'
import { withoutListenedFrom, withoutSituation } from '../domain/migrations'
import { normalizeText } from '../domain/search'
import type { Folder, Memory, MemoryGroup, MemoryMusic, Music, OrderRelation, PeriodGroup, Photo, SettingRow } from '../domain/types'
import {
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  type BackupData,
  backupDataSchema,
  type Manifest,
  manifestSchema,
  photoPath,
  RESTORABLE_SETTINGS,
  sha256Hex,
} from './format'

export class BackupError extends Error {}

/** バックアップに含まれるファイル名（それ以外は展開しない） */
const EXPECTED_ENTRY = /^(manifest\.json|data\.json|photos\/[A-Za-z0-9-]{1,200}(\.thumb)?\.jpg)$/
/** 1ファイル・1つの ZIP を展開したときの上限（異常に圧縮されたファイルへの備え） */
const MAX_ENTRY_BYTES = 200 * 1024 * 1024
const MAX_PART_BYTES = 1024 * 1024 * 1024

export interface ParsedBackup {
  backupId: string
  createdAt: string
  appVersion: string
  partCount: number
  data: BackupData
  photoFiles: Map<string, { full: Uint8Array; thumb: Uint8Array }>
  warnings: string[]
}

type PhotoRow = BackupData['photos'][number]

// ───────────────────────── 1. 読み込みと検証 ─────────────────────────

export async function readBackupFiles(files: Blob[]): Promise<ParsedBackup> {
  if (!files.length) throw new BackupError('バックアップファイルを選んでください')
  const parts: { manifest: Manifest; entries: Record<string, Uint8Array>; name: string }[] = []
  for (const file of files) {
    const name = file instanceof File ? file.name : 'バックアップ'
    let entries: Record<string, Uint8Array>
    let tooLarge = false
    try {
      // バックアップに含まれるはずのファイルだけを展開し、展開後の大きさにも上限を設ける
      let total = 0
      entries = unzipSync(new Uint8Array(await file.arrayBuffer()), {
        filter: (entry) => {
          if (!EXPECTED_ENTRY.test(entry.name)) return false
          total += entry.originalSize
          if (entry.originalSize > MAX_ENTRY_BYTES || total > MAX_PART_BYTES) tooLarge = true
          return !tooLarge
        },
      })
    } catch {
      throw new BackupError(`「${name}」を ZIP ファイルとして読み込めませんでした。ファイルが壊れているか、別の形式です`)
    }
    if (tooLarge) throw new BackupError(`「${name}」は大きすぎるため読み込めません。Fondant Step のバックアップか確認してください`)
    const rawManifest = entries['manifest.json']
    if (!rawManifest) throw new BackupError(`「${name}」は Fondant Step のバックアップではありません`)
    let manifestJson: unknown
    try {
      manifestJson = JSON.parse(new TextDecoder().decode(rawManifest))
    } catch {
      throw new BackupError(`「${name}」の manifest.json が壊れています`)
    }
    const format = (manifestJson as { format?: unknown })?.format
    if (format !== BACKUP_FORMAT) throw new BackupError(`「${name}」は Fondant Step のバックアップではありません`)
    const version = (manifestJson as { formatVersion?: unknown })?.formatVersion
    if (typeof version === 'number' && version > BACKUP_FORMAT_VERSION) {
      throw new BackupError('新しいバージョンのアプリで作成されたバックアップです。アプリを更新してから復元してください')
    }
    const parsed = manifestSchema.safeParse(manifestJson)
    if (!parsed.success) throw new BackupError(`「${name}」の manifest.json の内容が正しくありません`)
    parts.push({ manifest: parsed.data, entries, name })
  }

  const ids = new Set(parts.map((p) => p.manifest.backupId))
  if (ids.size > 1) throw new BackupError('別々のバックアップのファイルが混ざっています。同じ日時に作成したファイルだけを選んでください')
  const partCount = parts[0].manifest.partCount
  if (parts.some((p) => p.manifest.partCount !== partCount || p.manifest.part > partCount)) {
    throw new BackupError('分割されたバックアップの情報が一致しません。ファイルが壊れている可能性があります')
  }
  const indices = parts.map((p) => p.manifest.part)
  if (new Set(indices).size !== indices.length) throw new BackupError('同じファイルが2回選ばれています')
  const missing: number[] = []
  for (let i = 1; i <= partCount; i++) if (!indices.includes(i)) missing.push(i)
  if (missing.length) {
    throw new BackupError(
      `このバックアップは${partCount}個のファイルに分かれています。${missing.join('・')}番目のファイルも一緒に選んでください`,
    )
  }

  // SHA-256 の検証
  const warnings: string[] = []
  const verified = new Map<string, Uint8Array>()
  for (const part of parts) {
    for (const f of part.manifest.files) {
      const bytes = part.entries[f.path]
      const ok = bytes !== undefined && bytes.byteLength === f.size && (await sha256Hex(bytes)) === f.sha256
      if (ok) verified.set(f.path, bytes)
      else if (f.path === 'data.json') throw new BackupError('バックアップの本体（data.json）が壊れています。別のバックアップで復元してください')
    }
  }
  const dataBytes = verified.get('data.json')
  if (!dataBytes) throw new BackupError('バックアップの本体（data.json）が見つかりません')

  let rawData: unknown
  try {
    rawData = JSON.parse(new TextDecoder().decode(dataBytes))
  } catch {
    throw new BackupError('バックアップの本体（data.json）を読み込めませんでした')
  }
  const parsedData = backupDataSchema.safeParse(rawData)
  if (!parsedData.success) {
    const issue = parsedData.error.issues[0]
    throw new BackupError(`バックアップのデータ形式が正しくありません（${issue?.path.join('.') ?? '不明な箇所'}）`)
  }

  const { data, photoFiles } = cleanBackupData(parsedData.data, verified, warnings)
  const first = parts.find((p) => p.manifest.part === 1)!.manifest
  return {
    backupId: first.backupId,
    createdAt: first.createdAt,
    appVersion: first.appVersion,
    partCount,
    data,
    photoFiles,
    warnings,
  }
}

function dedupeById<T extends { id: string }>(rows: T[], label: string, warnings: string[]): T[] {
  const seen = new Set<string>()
  const result = rows.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)))
  if (result.length < rows.length) warnings.push(`${label}に重複したIDが${rows.length - result.length}件あり、1件にまとめました`)
  return result
}

/** 参照先のない関連・ファイルの欠けた写真を取り除く */
function cleanBackupData(
  raw: BackupData,
  verified: Map<string, Uint8Array>,
  warnings: string[],
): { data: BackupData; photoFiles: Map<string, { full: Uint8Array; thumb: Uint8Array }> } {
  // 古いバックアップの「当時の状況」は文章の末尾に移す
  const music = dedupeById(raw.music, '曲', warnings)
  const groups = dedupeById(raw.groups, 'グループ', warnings)
  const memoryIds = new Set(raw.memories.map((m) => m.id))
  const musicIds = new Set(music.map((m) => m.id))
  const groupIds = new Set(groups.map((g) => g.id))

  const dropCount = (label: string, before: number, after: number) => {
    if (after < before) warnings.push(`参照先のない${label}を${before - after}件取り込みません`)
  }
  const oldLinks = dedupeById(raw.memoryMusic, '曲の関連', warnings).filter(
    (l) => memoryIds.has(l.memoryId) && musicIds.has(l.musicId),
  )
  dropCount('曲の関連', raw.memoryMusic.length, oldLinks.length)
  // 古いバックアップの「聴き始めた日」は、その思い出の文章の末尾に移す
  const titles = new Map(music.map((m) => [m.id, m.title]))
  const migrated = withoutListenedFrom(dedupeById(raw.memories, '思い出', warnings).map(withoutSituation), oldLinks, (id) => titles.get(id))
  const memories = migrated.memories
  const memoryMusic = migrated.links
  // フォルダ：存在しない曲は外す（0.5.0 より前のバックアップにはフォルダがない）
  const folders = dedupeById(raw.folders ?? [], 'フォルダ', warnings).map((f) => ({
    ...f,
    musicIds: [...new Set(f.musicIds)].filter((id) => musicIds.has(id)),
  }))
  const memoryGroups = dedupeById(raw.memoryGroups, 'グループの関連', warnings).filter(
    (l) => memoryIds.has(l.memoryId) && groupIds.has(l.groupId),
  )
  dropCount('グループの関連', raw.memoryGroups.length, memoryGroups.length)
  const relations = dedupeById(raw.relations, '前後関係', warnings).filter(
    (r) => memoryIds.has(r.aId) && memoryIds.has(r.bId),
  )
  dropCount('前後関係', raw.relations.length, relations.length)

  const owners = { memory: memoryIds, music: musicIds, group: groupIds }
  const photoFiles = new Map<string, { full: Uint8Array; thumb: Uint8Array }>()
  let brokenFiles = 0
  const photos = dedupeById(raw.photos, '写真', warnings).filter((p) => {
    if (!owners[p.ownerType].has(p.ownerId)) return false
    const full = verified.get(photoPath(p.id, 'full'))
    const thumb = verified.get(photoPath(p.id, 'thumb'))
    if (!full || !thumb) {
      brokenFiles++
      return false
    }
    photoFiles.set(p.id, { full, thumb })
    return true
  })
  if (brokenFiles) warnings.push(`写真${brokenFiles}枚のファイルが見つからないか壊れているため、取り込みません`)
  dropCount('写真', raw.photos.length - brokenFiles, photos.length)

  const photoIds = new Set(photos.map((p) => p.id))
  let fixedCovers = 0
  const fixCover = <T extends { coverPhotoId: string | null }>(row: T): T => {
    if (row.coverPhotoId && !photoIds.has(row.coverPhotoId)) {
      fixedCovers++
      return { ...row, coverPhotoId: null }
    }
    return row
  }
  const data: BackupData = {
    memories: memories.map(fixCover),
    music,
    groups: groups.map(fixCover),
    memoryMusic,
    memoryGroups,
    relations,
    photos,
    folders,
    settings: raw.settings,
  }
  if (fixedCovers) warnings.push(`代表写真の指定${fixedCovers}件を解除しました（写真が見つからないため）`)
  return { data, photoFiles }
}

// ───────────────────────── 2. 統合計画 ─────────────────────────

export type ImportMode = 'replace' | 'merge'
/** 追加の際、同じIDで内容が異なるときの扱い */
export type ConflictPolicy = 'newer' | 'local' | 'backup'

export interface LocalState {
  memories: Memory[]
  music: Music[]
  groups: PeriodGroup[]
  memoryMusic: MemoryMusic[]
  memoryGroups: MemoryGroup[]
  relations: OrderRelation[]
  photos: Photo[]
  folders: Folder[]
  settings: SettingRow[]
  photoDataIds: string[]
}

export interface ImportStats {
  added: { memories: number; music: number; groups: number; photos: number; links: number; relations: number; folders: number }
  identical: number
  conflictsUsedBackup: number
  conflictsKeptLocal: number
  mergedMusic: number
  droppedRelations: number
}

export interface ImportPlan {
  mode: ImportMode
  next: Omit<LocalState, 'photoDataIds'>
  /** 書き込む写真データ（バックアップ内のID） */
  photoIdsToWrite: string[]
  /** 削除する写真データ */
  photoIdsToDelete: string[]
  clearDrafts: boolean
  stats: ImportStats
}

/** キー順に依存しない比較用の文字列（同期と共通） */
export { stableStringify }

function emptyStats(): ImportStats {
  return {
    added: { memories: 0, music: 0, groups: 0, photos: 0, links: 0, relations: 0, folders: 0 },
    identical: 0,
    conflictsUsedBackup: 0,
    conflictsKeptLocal: 0,
    mergedMusic: 0,
    droppedRelations: 0,
  }
}

export function planImport(local: LocalState, backup: ParsedBackup, mode: ImportMode, policy: ConflictPolicy = 'newer'): ImportPlan {
  const b = backup.data
  const stats = emptyStats()
  const localPhotoData = new Set(local.photoDataIds)

  if (mode === 'replace') {
    const keepSettings = local.settings.filter((s) => !RESTORABLE_SETTINGS.includes(s.key))
    const restored = b.settings.filter((s) => RESTORABLE_SETTINGS.includes(s.key))
    const backupPhotoIds = new Set(b.photos.map((p) => p.id))
    stats.added = {
      memories: b.memories.length,
      music: b.music.length,
      groups: b.groups.length,
      photos: b.photos.length,
      links: b.memoryMusic.length + b.memoryGroups.length,
      relations: b.relations.length,
      folders: b.folders?.length ?? 0,
    }
    return {
      mode,
      next: {
        memories: b.memories,
        music: b.music,
        groups: b.groups,
        memoryMusic: b.memoryMusic,
        memoryGroups: b.memoryGroups,
        relations: b.relations,
        photos: b.photos,
        folders: b.folders ?? [],
        settings: [...keepSettings, ...restored],
      },
      photoIdsToWrite: b.photos.map((p) => p.id).filter((id) => !localPhotoData.has(id)),
      photoIdsToDelete: [...localPhotoData].filter((id) => !backupPhotoIds.has(id)),
      clearDrafts: true,
      stats,
    }
  }

  // ── 追加（統合） ──
  const resolve = <T extends { id: string; updatedAt?: string }>(localRow: T, backupRow: T): T => {
    if (stableStringify(localRow) === stableStringify(backupRow)) {
      stats.identical++
      return localRow
    }
    const useBackup =
      policy === 'backup' ||
      (policy === 'newer' && (backupRow.updatedAt ?? '') > (localRow.updatedAt ?? ''))
    if (useBackup) stats.conflictsUsedBackup++
    else stats.conflictsKeptLocal++
    return useBackup ? backupRow : localRow
  }

  const mergeTable = <T extends { id: string; updatedAt?: string }>(localRows: T[], backupRows: T[], onAdd: () => void) => {
    const map = new Map(localRows.map((r) => [r.id, r]))
    for (const row of backupRows) {
      const existing = map.get(row.id)
      if (existing) map.set(row.id, resolve(existing, row))
      else {
        map.set(row.id, row)
        onAdd()
      }
    }
    return map
  }

  const memories = mergeTable(local.memories, b.memories, () => stats.added.memories++)
  const groups = mergeTable(local.groups, b.groups, () => stats.added.groups++)

  // 曲：同じID → 通常の統合。別IDでも同じ iTunes 曲、または同じ曲名・アーティスト・アルバムなら既存の曲にまとめる
  const musicIdMap = new Map<string, string>()
  const musicMap = new Map(local.music.map((m) => [m.id, m]))
  const signature = (m: Music) => `${normalizeText(m.title)}|${normalizeText(m.artist)}|${normalizeText(m.album)}`
  const byTrack = new Map(local.music.filter((m) => m.itunesTrackId !== null).map((m) => [m.itunesTrackId!, m.id]))
  const bySignature = new Map(local.music.map((m) => [signature(m), m.id]))
  for (const m of b.music) {
    const same = musicMap.get(m.id)
    if (same) {
      musicMap.set(m.id, resolve(same, m))
      musicIdMap.set(m.id, m.id)
      continue
    }
    const twin = (m.itunesTrackId !== null ? byTrack.get(m.itunesTrackId) : undefined) ?? bySignature.get(signature(m))
    if (twin) {
      musicIdMap.set(m.id, twin)
      stats.mergedMusic++
      continue
    }
    musicMap.set(m.id, m)
    musicIdMap.set(m.id, m.id)
    if (m.itunesTrackId !== null) byTrack.set(m.itunesTrackId, m.id)
    bySignature.set(signature(m), m.id)
    stats.added.music++
  }

  // 曲の関連：参照先を付け替え、同じ思い出×曲は1つにまとめる
  const songLinks = new Map(local.memoryMusic.map((l) => [`${l.memoryId}|${l.musicId}`, l]))
  const songOrder = new Map<string, number>()
  for (const l of local.memoryMusic) songOrder.set(l.memoryId, Math.max(songOrder.get(l.memoryId) ?? -1, l.order))
  for (const l of b.memoryMusic) {
    const musicId = musicIdMap.get(l.musicId) ?? l.musicId
    const key = `${l.memoryId}|${musicId}`
    if (songLinks.has(key)) continue
    const isNewMemory = !local.memories.some((m) => m.id === l.memoryId)
    const order = isNewMemory ? l.order : (songOrder.get(l.memoryId) ?? -1) + 1
    songOrder.set(l.memoryId, Math.max(songOrder.get(l.memoryId) ?? -1, order))
    songLinks.set(key, { ...l, musicId, order })
    stats.added.links++
  }

  const groupLinks = new Map(local.memoryGroups.map((l) => [`${l.memoryId}|${l.groupId}`, l]))
  for (const l of b.memoryGroups) {
    const key = `${l.memoryId}|${l.groupId}`
    if (groupLinks.has(key)) continue
    groupLinks.set(key, l)
    stats.added.links++
  }

  // フォルダ：同じIDは通常の統合。同じ YouTube のプレイリストから作られたフォルダは1つにまとめる。
  // 曲の参照先は付け替え、重複は1つにする
  const unique = (ids: string[]) => [...new Set(ids)]
  const folders = new Map(local.folders.map((f) => [f.id, f]))
  const bySource = new Map(local.folders.filter((f) => f.sourceId).map((f) => [`${f.source}|${f.sourceId}`, f.id]))
  for (const f of b.folders ?? []) {
    const row = { ...f, musicIds: unique(f.musicIds.map((id) => musicIdMap.get(id) ?? id)) }
    const same = folders.get(f.id)
    if (same) {
      folders.set(f.id, resolve(same, row))
      continue
    }
    const twinId = f.sourceId ? bySource.get(`${f.source}|${f.sourceId}`) : undefined
    const twin = twinId ? folders.get(twinId) : undefined
    if (twin) {
      folders.set(twin.id, { ...twin, musicIds: unique([...twin.musicIds, ...row.musicIds]) })
      continue
    }
    folders.set(f.id, row)
    if (f.sourceId) bySource.set(`${f.source}|${f.sourceId}`, f.id)
    stats.added.folders++
  }

  // 写真
  const photos = new Map(local.photos.map((p) => [p.id, p]))
  const photoIdsToWrite: string[] = []
  for (const p of b.photos) {
    if (photos.has(p.id)) continue
    const ownerId = p.ownerType === 'music' ? (musicIdMap.get(p.ownerId) ?? p.ownerId) : p.ownerId
    photos.set(p.id, { ...p, ownerId })
    if (!localPhotoData.has(p.id)) photoIdsToWrite.push(p.id)
    stats.added.photos++
  }
  // 代表写真は、結果に存在する写真だけ
  for (const [id, m] of memories) {
    if (m.coverPhotoId && !photos.has(m.coverPhotoId)) memories.set(id, { ...m, coverPhotoId: null })
  }
  for (const [id, g] of groups) {
    if (g.coverPhotoId && !photos.has(g.coverPhotoId)) groups.set(id, { ...g, coverPhotoId: null })
  }

  // 前後関係：重複をまとめ、矛盾・循環するもの（バックアップ側）は取り込まない
  const relKey = (r: OrderRelation) =>
    r.type === 'same' ? `same|${[r.aId, r.bId].sort().join('|')}` : `before|${r.aId}|${r.bId}`
  const relations = new Map(local.relations.map((r) => [r.id, r]))
  const relKeys = new Set(local.relations.map(relKey))
  const added: OrderRelation[] = []
  for (const r of b.relations) {
    if (relations.has(r.id) || relKeys.has(relKey(r))) continue
    relations.set(r.id, r)
    relKeys.add(relKey(r))
    added.push(r)
  }
  const memoryList = [...memories.values()]
  const before = computeLayout(memoryList, local.relations).invalidRelationIds
  const after = computeLayout(memoryList, [...relations.values()]).invalidRelationIds
  for (const r of added) {
    if (after.has(r.id) && !before.has(r.id)) {
      relations.delete(r.id)
      stats.droppedRelations++
    } else stats.added.relations++
  }

  return {
    mode,
    next: {
      memories: memoryList,
      music: [...musicMap.values()],
      groups: [...groups.values()],
      memoryMusic: [...songLinks.values()],
      memoryGroups: [...groupLinks.values()],
      relations: [...relations.values()],
      photos: [...photos.values()],
      folders: [...folders.values()],
      settings: local.settings,
    },
    photoIdsToWrite,
    photoIdsToDelete: [],
    clearDrafts: false,
    stats,
  }
}

// ───────────────────────── 3. 適用 ─────────────────────────

export async function readLocalState(db: ArchiveDB): Promise<LocalState> {
  return db.transaction('r', [...db.dataTables, db.settings, db.photoData], async () => {
    const [memories, music, groups, memoryMusic, memoryGroups, relations, photos, folders, settings, photoDataIds] = await Promise.all([
      db.memories.toArray(),
      db.music.toArray(),
      db.groups.toArray(),
      db.memoryMusic.toArray(),
      db.memoryGroups.toArray(),
      db.relations.toArray(),
      db.photos.toArray(),
      db.folders.toArray(),
      db.settings.toArray(),
      db.photoData.toCollection().primaryKeys(),
    ])
    return { memories, music, groups, memoryMusic, memoryGroups, relations, photos, folders, settings, photoDataIds }
  })
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

export async function applyImport(
  db: ArchiveDB,
  plan: ImportPlan,
  backup: ParsedBackup,
  opts: { onProgress?: (done: number, total: number) => void; failAfterPhotos?: boolean } = {},
): Promise<void> {
  // A) 写真データを書き込む（新しいIDのみ。既存データには触れない）
  const total = plan.photoIdsToWrite.length
  for (let i = 0; i < total; i += 10) {
    const batch = plan.photoIdsToWrite.slice(i, i + 10).map((id) => {
      const files = backup.photoFiles.get(id)
      if (!files) throw new BackupError('写真データの準備に失敗しました')
      return { id, full: toArrayBuffer(files.full), thumb: toArrayBuffer(files.thumb) }
    })
    await db.photoData.bulkPut(batch)
    opts.onProgress?.(Math.min(i + 10, total), total)
  }

  // B) メタデータを1つのトランザクションで置き換える（失敗すれば全体が元に戻る）
  await db.transaction('rw', [...db.dataTables, db.settings, db.photoData, db.drafts, db.trash, db.history], async () => {
    if (opts.failAfterPhotos) throw new Error('テスト用の失敗')
    const n = plan.next
    if (plan.mode === 'replace') {
      // 上書きで外れる記録は、写真ごと最近削除した記録に30日間残す
      const local = buildAggregates(await loadSnapshot(db))
      const kept = new Set(buildAggregates(n).keys())
      const now = new Date().toISOString()
      for (const [key, agg] of local) {
        if (agg.kind !== 'r' && !kept.has(key)) await captureTrash(db, key, 'restore', now)
      }
      await Promise.all([...db.dataTables.map((t) => t.clear()), db.settings.clear()])
    }
    if (plan.clearDrafts) await db.drafts.clear()
    await db.memories.bulkPut(n.memories)
    await db.music.bulkPut(n.music)
    await db.groups.bulkPut(n.groups)
    await db.memoryMusic.bulkPut(n.memoryMusic)
    await db.memoryGroups.bulkPut(n.memoryGroups)
    await db.relations.bulkPut(n.relations)
    await db.photos.bulkPut(n.photos)
    await db.folders.bulkPut(n.folders)
    await db.settings.bulkPut(n.settings)
    // 最近削除した記録・以前の内容が参照している写真のデータは残す
    const retained = await retainedPhotoIds(db)
    await db.photoData.bulkDelete(plan.photoIdsToDelete.filter((id) => !retained.has(id)))
    await db.settings.put({ key: 'lastChangeAt', value: new Date().toISOString() })
    if (plan.mode === 'replace') {
      // 復元直後のデータはバックアップと一致している
      await db.settings.put({ key: 'lastBackupAt', value: new Date().toISOString() })
    }
  })
}

export function summarizeBackup(p: ParsedBackup): { memories: number; music: number; groups: number; photos: number } {
  return {
    memories: p.data.memories.length,
    music: p.data.music.length,
    groups: p.data.groups.length,
    photos: p.data.photos.length,
  }
}

export type { PhotoRow }
