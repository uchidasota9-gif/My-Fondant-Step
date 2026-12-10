/**
 * バックアップ（ZIP）の形式と検証。
 *
 * fondant-step-backup-YYYYMMDD-HHmm[-partN].zip
 *   manifest.json   形式・バージョン・件数・このファイルに含まれる各ファイルの SHA-256
 *   data.json       全テーブル（写真のバイナリを除く）※1つ目のファイルのみ
 *   photos/<id>.jpg / photos/<id>.thumb.jpg
 */
import * as z from 'zod/mini'

export const BACKUP_FORMAT = 'fondant-step-backup'
/** 互換性のない変更をしたら上げる */
export const BACKUP_FORMAT_VERSION = 1

const iso = z.string().check(z.minLength(1))
const id = z.string().check(z.minLength(1), z.maxLength(200))

const season = z.enum(['spring', 'summer', 'autumn', 'winter'])
const datePoint = z.discriminatedUnion('p', [
  z.object({ p: z.literal('day'), y: z.int(), m: z.int(), d: z.int(), approx: z.optional(z.boolean()) }),
  z.object({ p: z.literal('month'), y: z.int(), m: z.int(), approx: z.optional(z.boolean()) }),
  z.object({ p: z.literal('season'), y: z.int(), s: season, approx: z.optional(z.boolean()) }),
  z.object({ p: z.literal('year'), y: z.int(), approx: z.optional(z.boolean()) }),
])
export const fuzzyDateSchema = z.object({ start: datePoint, end: z.optional(datePoint) })

const gradeSchema = z.object({
  stage: z.enum([
    'preschool',
    'elementary',
    'junior',
    'high',
    'kosen',
    'vocational',
    'juniorCollege',
    'university',
    'masters',
    'doctoral',
    'ronin',
    'working',
    'other',
  ]),
  year: z.nullable(z.int()),
  label: z.string(),
})

const memoryFields = {
  id,
  title: z.string(),
  body: z.string(),
  date: fuzzyDateSchema,
  grade: z.nullable(gradeSchema),
  age: z.string(),
  affiliations: z.array(z.string()),
  place: z.string(),
  placement: z.object({ posKey: z.nullable(z.number()), tieOrder: z.number(), locked: z.boolean() }),
  coverPhotoId: z.nullable(id),
  createdAt: iso,
  updatedAt: iso,
}

/** 思い出（いまの形。同期で使う） */
export const memoryRowSchema = z.object(memoryFields)

const memorySchema = z.object({
  ...memoryFields,
  /** 廃止した項目（古いバックアップのみ。復元時に文章へ移す） */
  situation: z.optional(z.string()),
})

export const musicSchema = z.object({
  id,
  title: z.string(),
  artist: z.string(),
  album: z.string(),
  source: z.enum(['itunes', 'manual']),
  itunesTrackId: z.nullable(z.int()),
  artworkUrl: z.nullable(z.string()),
  trackViewUrl: z.nullable(z.string()),
  releaseDate: z.nullable(z.string()),
  createdAt: iso,
  updatedAt: iso,
})

export const groupSchema = z.object({
  id,
  name: z.string(),
  description: z.string(),
  date: z.nullable(fuzzyDateSchema),
  coverPhotoId: z.nullable(id),
  frameMode: z.enum(['prefer', 'auto', 'label']),
  createdAt: iso,
  updatedAt: iso,
})

const memoryMusicFields = { id, memoryId: id, musicId: id, order: z.number(), createdAt: iso }

/** 思い出と曲の関連（いまの形。同期で使う） */
export const memoryMusicRowSchema = z.object(memoryMusicFields)

const memoryMusicSchema = z.object({
  ...memoryMusicFields,
  /** 廃止した項目（古いバックアップのみ。復元時に思い出の文章へ移す） */
  listenedFrom: z.optional(z.nullable(fuzzyDateSchema)),
})

export const folderSchema = z.object({
  id,
  name: z.string(),
  source: z.enum(['youtube', 'list', 'manual']),
  sourceId: z.nullable(z.string()),
  musicIds: z.array(id),
  createdAt: iso,
  updatedAt: iso,
})

export const memoryGroupSchema = z.object({ id, memoryId: id, groupId: id, createdAt: iso })

export const relationSchema = z.object({ id, aId: id, bId: id, type: z.enum(['before', 'same']), createdAt: iso })

export const photoSchema = z.object({
  id,
  ownerType: z.enum(['memory', 'group', 'music']),
  ownerId: id,
  order: z.number(),
  width: z.number(),
  height: z.number(),
  bytes: z.number(),
  thumbBytes: z.number(),
  createdAt: iso,
})

export const backupDataSchema = z.object({
  memories: z.array(memorySchema),
  music: z.array(musicSchema),
  groups: z.array(groupSchema),
  memoryMusic: z.array(memoryMusicSchema),
  memoryGroups: z.array(memoryGroupSchema),
  relations: z.array(relationSchema),
  photos: z.array(photoSchema),
  /** 0.5.0 で追加（それ以前のバックアップにはない） */
  folders: z.optional(z.array(folderSchema)),
  settings: z.array(z.object({ key: z.string(), value: z.unknown() })),
})

export type BackupData = z.infer<typeof backupDataSchema>

export const manifestSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  formatVersion: z.int(),
  appVersion: z.string(),
  schemaVersion: z.int(),
  backupId: z.string().check(z.minLength(1)),
  createdAt: iso,
  part: z.int().check(z.minimum(1)),
  partCount: z.int().check(z.minimum(1)),
  counts: z.object({
    memories: z.int(),
    music: z.int(),
    groups: z.int(),
    photos: z.int(),
  }),
  files: z.array(z.object({ path: z.string(), size: z.int(), sha256: z.string() })),
})

export type Manifest = z.infer<typeof manifestSchema>

/** 復元時に端末の設定として引き継ぐキー（上書き復元のときのみ） */
export const RESTORABLE_SETTINGS = ['seasonTheme', 'moveConfirm']

/** バックアップに含めない、端末ごとの設定（秘密の値を含む） */
export const DEVICE_ONLY_SETTINGS = ['youtubeApiKey']

export function photoPath(photoId: string, variant: 'full' | 'thumb'): string {
  return `photos/${photoId}${variant === 'thumb' ? '.thumb' : ''}.jpg`
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
