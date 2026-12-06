/**
 * バックアップの作成（写真を含む ZIP）。
 * iPhone のメモリ制限に配慮し、写真は1枚ずつ読み込んで ZIP に書き込み、
 * 合計が上限を超える場合は複数のファイルに分割する。
 */
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import { type ArchiveDB, newId, SCHEMA_VERSION } from '../db/db'
import type { Photo } from '../domain/types'
import { APP_VERSION } from '../version'
import { BACKUP_FORMAT, BACKUP_FORMAT_VERSION, type BackupData, DEVICE_ONLY_SETTINGS, type Manifest, photoPath, sha256Hex } from './format'

export const DEFAULT_PART_LIMIT = 200 * 1024 * 1024

export interface BackupResult {
  files: File[]
  backupId: string
  createdAt: string
  totalBytes: number
  counts: Manifest['counts']
}

export interface ExportProgress {
  done: number
  total: number
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

export function backupFileName(date: Date, part?: { index: number; count: number }): string {
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`
  const suffix = part && part.count > 1 ? `-part${part.index}of${part.count}` : ''
  return `fondant-step-backup-${stamp}${suffix}.zip`
}

/** バックアップ対象のデータ（下書きと写真のバイナリを除く） */
export async function collectBackupData(db: ArchiveDB): Promise<BackupData> {
  return db.transaction('r', [...db.dataTables, db.settings], async () => {
    const [memories, music, groups, memoryMusic, memoryGroups, relations, photos, folders, settings] = await Promise.all([
      db.memories.toArray(),
      db.music.toArray(),
      db.groups.toArray(),
      db.memoryMusic.toArray(),
      db.memoryGroups.toArray(),
      db.relations.toArray(),
      db.photos.toArray(),
      db.folders.toArray(),
      db.settings.toArray(),
    ])
    return {
      memories,
      music,
      groups,
      memoryMusic,
      memoryGroups,
      relations,
      photos: photos.filter((p): p is Photo & { ownerType: 'memory' | 'group' | 'music' } => p.ownerType !== 'draft'),
      folders,
      // 端末ごとの秘密の値（YouTube の API キーなど）はバックアップに含めない
      settings: settings.filter((s) => !DEVICE_ONLY_SETTINGS.includes(s.key)),
    }
  })
}

class ZipWriter {
  private chunks: Uint8Array[] = []
  private zip: Zip
  private error: Error | null = null
  private finished: Promise<Blob>
  readonly files: Manifest['files'] = []

  constructor() {
    let resolve!: (b: Blob) => void
    let reject!: (e: Error) => void
    this.finished = new Promise<Blob>((res, rej) => {
      resolve = res
      reject = rej
    })
    this.zip = new Zip((err, chunk, final) => {
      if (err) {
        this.error = err
        reject(err)
        return
      }
      this.chunks.push(chunk)
      if (final) resolve(new Blob(this.chunks as BlobPart[], { type: 'application/zip' }))
    })
  }

  async add(path: string, data: Uint8Array, compress: boolean, listInManifest = true): Promise<void> {
    if (this.error) throw this.error
    if (listInManifest) this.files.push({ path, size: data.byteLength, sha256: await sha256Hex(data) })
    const entry = compress ? new ZipDeflate(path, { level: 6 }) : new ZipPassThrough(path)
    this.zip.add(entry)
    entry.push(data, true)
  }

  end(): Promise<Blob> {
    this.zip.end()
    return this.finished
  }
}

export async function createBackup(
  db: ArchiveDB,
  opts: { partLimit?: number; now?: Date; onProgress?: (p: ExportProgress) => void } = {},
): Promise<BackupResult> {
  const partLimit = opts.partLimit ?? DEFAULT_PART_LIMIT
  const now = opts.now ?? new Date()
  const data = await collectBackupData(db)
  const backupId = newId()
  const createdAt = now.toISOString()
  const dataJson = new TextEncoder().encode(JSON.stringify(data))
  const counts = {
    memories: data.memories.length,
    music: data.music.length,
    groups: data.groups.length,
    photos: data.photos.length,
  }

  // 写真を分割単位に振り分ける（1つ目は data.json を含む）
  const parts: Photo[][] = [[]]
  let size = dataJson.byteLength
  for (const photo of data.photos) {
    const photoSize = photo.bytes + photo.thumbBytes
    if (size + photoSize > partLimit && parts[parts.length - 1].length > 0) {
      parts.push([])
      size = 0
    }
    parts[parts.length - 1].push(photo)
    size += photoSize
  }

  const files: File[] = []
  let done = 0
  let totalBytes = 0
  opts.onProgress?.({ done, total: data.photos.length })
  for (let i = 0; i < parts.length; i++) {
    const writer = new ZipWriter()
    if (i === 0) await writer.add('data.json', dataJson, true)
    for (const photo of parts[i]) {
      const stored = await db.photoData.get(photo.id)
      if (!stored) throw new Error(`写真データが見つかりません（${photo.id}）。設定の「データの点検」を実行してから、もう一度お試しください`)
      await writer.add(photoPath(photo.id, 'full'), new Uint8Array(stored.full), false)
      await writer.add(photoPath(photo.id, 'thumb'), new Uint8Array(stored.thumb), false)
      done++
      opts.onProgress?.({ done, total: data.photos.length })
    }
    const manifest: Manifest = {
      format: BACKUP_FORMAT,
      formatVersion: BACKUP_FORMAT_VERSION,
      appVersion: APP_VERSION,
      schemaVersion: SCHEMA_VERSION,
      backupId,
      createdAt,
      part: i + 1,
      partCount: parts.length,
      counts,
      files: writer.files,
    }
    await writer.add('manifest.json', new TextEncoder().encode(JSON.stringify(manifest, null, 2)), true, false)
    const blob = await writer.end()
    totalBytes += blob.size
    files.push(new File([blob], backupFileName(now, { index: i + 1, count: parts.length }), { type: 'application/zip' }))
  }
  return { files, backupId, createdAt, totalBytes, counts }
}
