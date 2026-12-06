/**
 * 保存データの型。Memory / Music / PeriodGroup はそれぞれ独立し、
 * 関係はすべて中間テーブル（MemoryMusic / MemoryGroup / OrderRelation）で持つ。
 */
import type { FuzzyDate } from './fuzzyDate'
import type { Grade } from './grade'

export type Id = string

export interface Placement {
  /** タイムライン上の位置（日数）。null は自動配置。日付とは独立。 */
  posKey: number | null
  /** 同じ位置に並ぶ記録どうしの順番（小さいほど上） */
  tieOrder: number
  /** ロック中はドラッグ・位置調整ができない */
  locked: boolean
}

export interface Memory {
  id: Id
  title: string
  body: string
  date: FuzzyDate
  grade: Grade | null
  /** 当時の年齢（「14」「14〜15」など自由記述） */
  age: string
  /** 当時の所属（学校・部活動など。複数可） */
  affiliations: string[]
  place: string
  placement: Placement
  /** 代表写真（タイムラインに表示）。null なら先頭の写真 */
  coverPhotoId: Id | null
  createdAt: string
  updatedAt: string
}

export type MusicSource = 'itunes' | 'manual'

export interface Music {
  id: Id
  title: string
  artist: string
  album: string
  source: MusicSource
  /** iTunes の曲ID（重複登録の防止に使う） */
  itunesTrackId: number | null
  /** Apple の画像URL（表示のみ。端末には保存しない） */
  artworkUrl: string | null
  /** Apple Music の曲ページ */
  trackViewUrl: string | null
  releaseDate: string | null
  createdAt: string
  updatedAt: string
}

export interface MemoryMusic {
  id: Id
  memoryId: Id
  musicId: Id
  /** 思い出の中での曲の並び順（先頭が代表曲） */
  order: number
  // 「聴き始めた日」（listenedFrom）は 2026-12-06 に廃止。入力済みの日付は思い出の文章へ移した
  createdAt: string
}

/** 曲のフォルダ（プレイリストのように曲をまとめる。一斉登録で作られ、手動でも作れる） */
export interface Folder {
  id: Id
  name: string
  /** 作られ方：YouTube のプレイリスト／貼り付けた一覧／手動 */
  source: 'youtube' | 'list' | 'manual'
  /** YouTube のプレイリスト ID（同じプレイリストを読み込んだら同じフォルダに追加する） */
  sourceId: string | null
  /** 曲の並び（プレイリストの順）。1曲は複数のフォルダに入れられる */
  musicIds: Id[]
  createdAt: string
  updatedAt: string
}

export type FrameMode = 'prefer' | 'auto' | 'label'

export interface PeriodGroup {
  id: Id
  name: string
  description: string
  /** 任意。グループと日付は独立 */
  date: FuzzyDate | null
  coverPhotoId: Id | null
  /** タイムラインでの表示：枠を優先 / 自動 / ラベルのみ */
  frameMode: FrameMode
  createdAt: string
  updatedAt: string
}

export interface MemoryGroup {
  id: Id
  memoryId: Id
  groupId: Id
  createdAt: string
}

export type RelationType = 'before' | 'same'

export interface OrderRelation {
  id: Id
  /** before: a は b より前 / same: a と b は同時期 */
  aId: Id
  bId: Id
  type: RelationType
  createdAt: string
}

export type PhotoOwnerType = 'memory' | 'group' | 'music' | 'draft'

export interface Photo {
  id: Id
  ownerType: PhotoOwnerType
  ownerId: Id
  order: number
  width: number
  height: number
  /** 保存しているフルサイズ画像のバイト数 */
  bytes: number
  /** サムネイルのバイト数（バックアップの分割計算に使う） */
  thumbBytes: number
  createdAt: string
}

export interface PhotoData {
  id: Id
  /** 長辺2048pxの JPEG */
  full: ArrayBuffer
  /** 長辺480pxの JPEG */
  thumb: ArrayBuffer
}

export interface Draft {
  id: string
  kind: 'memory' | 'group'
  payload: unknown
  updatedAt: string
}

export interface SettingRow {
  key: string
  value: unknown
}

/** UI が一度に読み込むアーカイブ全体（写真のバイナリを除く） */
export interface ArchiveSnapshot {
  memories: Memory[]
  music: Music[]
  groups: PeriodGroup[]
  memoryMusic: MemoryMusic[]
  memoryGroups: MemoryGroup[]
  relations: OrderRelation[]
  photos: Photo[]
  folders: Folder[]
}
