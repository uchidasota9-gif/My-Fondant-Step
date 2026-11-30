/**
 * 端末内データベース（IndexedDB / Dexie）。
 * スキーマを変更するときは version を上げ、upgrade で既存データを移行すること（削除して作り直さない）。
 */
import Dexie, { type Table } from 'dexie'
import type {
  Draft,
  Memory,
  MemoryGroup,
  MemoryMusic,
  Music,
  OrderRelation,
  PeriodGroup,
  Photo,
  PhotoData,
  SettingRow,
} from '../domain/types'

export const DB_NAME = 'fondant-step'
export const SCHEMA_VERSION = 1

export class ArchiveDB extends Dexie {
  memories!: Table<Memory, string>
  music!: Table<Music, string>
  groups!: Table<PeriodGroup, string>
  memoryMusic!: Table<MemoryMusic, string>
  memoryGroups!: Table<MemoryGroup, string>
  relations!: Table<OrderRelation, string>
  photos!: Table<Photo, string>
  photoData!: Table<PhotoData, string>
  drafts!: Table<Draft, string>
  settings!: Table<SettingRow, string>

  constructor(name = DB_NAME) {
    super(name)
    this.version(SCHEMA_VERSION).stores({
      memories: 'id, updatedAt',
      music: 'id, itunesTrackId, updatedAt',
      groups: 'id, updatedAt',
      memoryMusic: 'id, memoryId, musicId, [memoryId+musicId]',
      memoryGroups: 'id, memoryId, groupId, [memoryId+groupId]',
      relations: 'id, aId, bId',
      photos: 'id, [ownerType+ownerId], ownerId',
      photoData: 'id',
      drafts: 'id, updatedAt',
      settings: 'key',
    })
  }

  /** 思い出・曲・グループとその関連（写真のバイナリ以外）を扱うテーブル */
  get dataTables() {
    return [this.memories, this.music, this.groups, this.memoryMusic, this.memoryGroups, this.relations, this.photos]
  }
}

export const db = new ArchiveDB()

export function newId(): string {
  return crypto.randomUUID()
}

export function nowIso(): string {
  return new Date().toISOString()
}
