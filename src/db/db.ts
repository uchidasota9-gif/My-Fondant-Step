/**
 * 端末内データベース（IndexedDB / Dexie）。
 * スキーマを変更するときは version を上げ、upgrade で既存データを移行すること（削除して作り直さない）。
 */
import Dexie, { type Table } from 'dexie'
import { mergeSituationIntoBody } from '../domain/migrations'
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
export const SCHEMA_VERSION = 2

/** テーブルとインデックスの定義（v1 から変更なし） */
export const STORES = {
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
}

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
    this.version(1).stores(STORES)
    // v2：「当時の状況」を廃止。入力済みの内容は文章の末尾に移す
    this.version(2)
      .stores(STORES)
      .upgrade((tx) =>
        tx
          .table('memories')
          .toCollection()
          .modify((m: Memory & { situation?: unknown }) => {
            m.body = mergeSituationIntoBody(m.body ?? '', m.situation)
            delete m.situation
          }),
      )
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
