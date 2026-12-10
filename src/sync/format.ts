/**
 * ドライブに置く同期ファイルの形式。
 *
 *   <ns>-vault.json          暗号化の設定（暗号化しない。crypto.ts）
 *   <ns>-state-<端末ID>.bin   その端末のすべてのまとまりと削除の印：JSON → gzip → 暗号化
 *   <ns>-photo-<写真ID>.bin   写真（長辺2048px と 480px の JPEG）：暗号化。一度書いたら変えない
 *
 * <ns> は公開版が fs1、試験版が fs1test（試験版は公開版のデータに触れない）。
 */
import { gunzipSync, gzipSync } from 'fflate'
import * as z from 'zod/mini'
import {
  folderSchema,
  groupSchema,
  memoryGroupSchema,
  memoryMusicRowSchema,
  memoryRowSchema,
  musicSchema,
  photoSchema,
  relationSchema,
} from '../backup/format'
import { type Aggregate, aggregateKey, normalizeAggregate, parseAggKey } from '../db/aggregates'
import type { PhotoData } from '../domain/types'
import { decryptBytes, encryptBytes, fileAad } from './crypto'
import type { SyncItem } from './local'
import { isDeviceId, isStamp } from './stamp'

export const STATE_FORMAT = 'fondant-step-sync-state'
/** 互換性のない変更をしたら上げる（古い版のアプリは、より新しい形式のファイルを取り込まない） */
export const STATE_FORMAT_VERSION = 1

export type DriveFileKind = 'vault' | 'state' | 'photo'

export function vaultFileName(ns: string): string {
  return `${ns}-vault.json`
}
export function stateFileName(ns: string, deviceId: string): string {
  return `${ns}-state-${deviceId}.bin`
}
export function photoFileName(ns: string, photoId: string): string {
  return `${ns}-photo-${photoId}.bin`
}

// ───────────────────────── 同期ファイル（端末ごと） ─────────────────────────

const aggregateSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('m'),
    memory: memoryRowSchema,
    songs: z.array(memoryMusicRowSchema),
    groups: z.array(memoryGroupSchema),
    photos: z.array(photoSchema),
  }),
  z.object({ kind: z.literal('s'), music: musicSchema, photos: z.array(photoSchema) }),
  z.object({ kind: z.literal('g'), group: groupSchema, photos: z.array(photoSchema) }),
  z.object({ kind: z.literal('f'), folder: folderSchema }),
  z.object({ kind: z.literal('r'), relation: relationSchema }),
])

const stamp = z.string().check(z.refine(isStamp, '版の形式が違います'))

const itemSchema = z.object({
  k: z.string().check(z.maxLength(300)),
  v: stamp,
  b: z.nullable(stamp),
  d: z.optional(z.literal(1)),
  a: z.optional(z.literal(1)),
  i: z.optional(z.string().check(z.maxLength(300))),
  data: z.optional(aggregateSchema),
})

const stateEnvelopeSchema = z.object({
  format: z.literal(STATE_FORMAT),
  version: z.int(),
  deviceId: z.string().check(z.refine(isDeviceId, '端末IDの形式が違います')),
  device: z.object({ label: z.string().check(z.maxLength(100)) }),
  appVersion: z.string().check(z.maxLength(50)),
  savedAt: z.string(),
  items: z.array(z.unknown()),
})

export interface StateFile {
  format: typeof STATE_FORMAT
  version: number
  deviceId: string
  device: { label: string }
  appVersion: string
  savedAt: string
  items: SyncItem[]
}

/** 読めなかった同期ファイル */
export class StateFormatError extends Error {
  /** 新しい版のアプリで作られた */
  readonly newer: boolean

  constructor(message: string, newer = false) {
    super(message)
    this.name = 'StateFormatError'
    this.newer = newer
  }
}

/** 1項目を確かめる。おかしければ null（その項目だけ取り込まない） */
export function parseItem(raw: unknown): SyncItem | null {
  const parsed = itemSchema.safeParse(raw)
  if (!parsed.success) return null
  const { k, v, b, d, a, i, data } = parsed.data
  const key = parseAggKey(k)
  if (!key) return null
  const item: SyncItem = { k, v, b }
  if (a) item.a = 1
  if (d) {
    if (data) return null
    item.d = 1
    if (i !== undefined) {
      const into = parseAggKey(i)
      if (key.kind !== 's' || !into || into.kind !== 's' || i === k) return null
      item.i = i
    }
    return item
  }
  if (!data || i !== undefined) return null
  const agg = normalizeAggregate(data as Aggregate)
  if (aggregateKey(agg) !== k) return null
  item.data = agg
  return item
}

export function encodeState(file: StateFile): Uint8Array<ArrayBuffer> {
  return gzipSync(new TextEncoder().encode(JSON.stringify(file)), { level: 6 }) as Uint8Array<ArrayBuffer>
}

/** 同期ファイルを読む。項目ごとに確かめ、おかしな項目は数えて外す */
export function decodeState(bytes: Uint8Array): { file: StateFile; skipped: number } {
  let json: unknown
  try {
    json = JSON.parse(new TextDecoder().decode(gunzipSync(bytes)))
  } catch {
    throw new StateFormatError('同期のファイルを読めませんでした')
  }
  const envelope = stateEnvelopeSchema.safeParse(json)
  if (!envelope.success) {
    const version = (json as { version?: unknown } | null)?.version
    if (typeof version === 'number' && version > STATE_FORMAT_VERSION) {
      throw new StateFormatError('新しい版のアプリで作られた同期のファイルです', true)
    }
    throw new StateFormatError('同期のファイルの形式が違います')
  }
  if (envelope.data.version > STATE_FORMAT_VERSION) {
    throw new StateFormatError('新しい版のアプリで作られた同期のファイルです', true)
  }
  const items: SyncItem[] = []
  let skipped = 0
  const seen = new Set<string>()
  for (const raw of envelope.data.items) {
    const item = parseItem(raw)
    if (!item || seen.has(item.k)) {
      skipped++
      continue
    }
    seen.add(item.k)
    items.push(item)
  }
  return { file: { ...envelope.data, format: STATE_FORMAT, items }, skipped }
}

export async function sealState(key: CryptoKey, vaultId: string, file: StateFile): Promise<Uint8Array<ArrayBuffer>> {
  return encryptBytes(key, encodeState(file), fileAad('state', file.deviceId, vaultId))
}

/** 暗号化された同期ファイルを開く。ファイル名の端末IDと中身の端末IDが違えば読まない */
export async function openState(
  key: CryptoKey,
  vaultId: string,
  deviceId: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<{ file: StateFile; skipped: number }> {
  const plain = await decryptBytes(key, bytes, fileAad('state', deviceId, vaultId))
  const result = decodeState(plain)
  if (result.file.deviceId !== deviceId) throw new StateFormatError('同期のファイルの端末が違います')
  return result
}

// ───────────────────────── 写真 ─────────────────────────

/** 写真のデータ：[フルサイズの長さ（4バイト）][フルサイズ][サムネイル] */
export function encodePhoto(data: PhotoData): Uint8Array<ArrayBuffer> {
  const full = new Uint8Array(data.full)
  const thumb = new Uint8Array(data.thumb)
  const out = new Uint8Array(4 + full.length + thumb.length)
  new DataView(out.buffer).setUint32(0, full.length)
  out.set(full, 4)
  out.set(thumb, 4 + full.length)
  return out
}

export function decodePhoto(id: string, bytes: Uint8Array): PhotoData {
  if (bytes.length < 4) throw new StateFormatError('写真のデータが壊れています')
  const fullLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0)
  if (4 + fullLength > bytes.length) throw new StateFormatError('写真のデータが壊れています')
  const full = bytes.slice(4, 4 + fullLength)
  const thumb = bytes.slice(4 + fullLength)
  return { id, full: full.buffer, thumb: thumb.buffer }
}

export async function sealPhoto(key: CryptoKey, vaultId: string, data: PhotoData): Promise<Uint8Array<ArrayBuffer>> {
  return encryptBytes(key, encodePhoto(data), fileAad('photo', data.id, vaultId))
}

export async function openPhoto(
  key: CryptoKey,
  vaultId: string,
  photoId: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<PhotoData> {
  return decodePhoto(photoId, await decryptBytes(key, bytes, fileAad('photo', photoId, vaultId)))
}

// ───────────────────────── 端末の名前 ─────────────────────────

/** 端末の種類（同期の画面で、どの端末のファイルかを示すため） */
export function deviceLabel(userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent): string {
  if (/iPhone/.test(userAgent)) return 'iPhone'
  if (/iPad/.test(userAgent) || (/Macintosh/.test(userAgent) && typeof document !== 'undefined' && 'ontouchend' in document)) {
    return 'iPad'
  }
  if (/Android/.test(userAgent)) return 'Android'
  if (/Windows/.test(userAgent)) return 'Windows のパソコン'
  if (/Macintosh|Mac OS X/.test(userAgent)) return 'Mac'
  if (/Linux|CrOS/.test(userAgent)) return 'パソコン'
  return 'この端末'
}
