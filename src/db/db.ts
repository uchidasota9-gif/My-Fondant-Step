/**
 * 端末内データベース（IndexedDB / Dexie）。
 * スキーマを変更するときは version を上げ、upgrade で既存データを移行すること（削除して作り直さない）。
 */
import Dexie, { type Table } from 'dexie'
import { mergeSituationIntoBody, withoutListenedFrom } from '../domain/migrations'
import type { HistoryEntry, TrashEntry } from './trash'
import type {
  Draft,
  Folder,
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

/** 試験版（/test/）は公開版と別のデータベースを使う */
export const DB_NAME = import.meta.env.VITE_DB_NAME?.trim() || 'fondant-step'
export const SCHEMA_VERSION = 4

/** v1・v2 のテーブルとインデックスの定義 */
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

/** v3：曲のフォルダを追加 */
export const STORES_V3 = { ...STORES, folders: 'id, sourceId, updatedAt' }

/**
 * v4：最近削除した記録（trash）、以前の内容（history）、同期の情報（syncMeta・syncState）を追加。
 * どれもバックアップには含めず、復元でも変えない（dataTables に入れない）。
 */
export const STORES_V4 = {
  ...STORES_V3,
  trash: 'id, deletedAt, key, *photoIds',
  history: 'id, savedAt, key, *photoIds',
  syncMeta: 'key',
  syncState: 'key',
}

/** 同期：まとまりごとの版（v: 版、b: もとにした版、h: 内容のハッシュ、d: 削除の印、a: 自動の版、i: まとめた先） */
export interface SyncMetaRow {
  key: string
  v: string
  b: string | null
  h: string
  d?: 1
  a?: 1
  i?: string
}

/** 同期：端末ごとの状態（端末ID・時計・トークン・データ鍵など。同期しない） */
export interface SyncStateRow {
  key: string
  value: unknown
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
  folders!: Table<Folder, string>
  trash!: Table<TrashEntry, string>
  history!: Table<HistoryEntry, string>
  syncMeta!: Table<SyncMetaRow, string>
  syncState!: Table<SyncStateRow, string>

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
    // v3：曲のフォルダを追加。「聴き始めた日」を廃止し、入力済みの日付は思い出の文章の末尾に移す
    this.version(3)
      .stores(STORES_V3)
      .upgrade(async (tx) => {
        const [memories, links, music] = await Promise.all([
          tx.table('memories').toArray() as Promise<Memory[]>,
          tx.table('memoryMusic').toArray() as Promise<(MemoryMusic & { listenedFrom?: unknown })[]>,
          tx.table('music').toArray() as Promise<Music[]>,
        ])
        const titles = new Map(music.map((m) => [m.id, m.title]))
        const result = withoutListenedFrom(memories, links, (id) => titles.get(id))
        const changed = result.memories.filter((m, i) => m !== memories[i])
        await tx.table('memories').bulkPut(changed)
        await tx.table('memoryMusic').bulkPut(result.links)
      })
    // v4：テーブルの追加のみ（既存のデータは変えない）
    this.version(4).stores(STORES_V4)
  }

  /** 思い出・曲・グループとその関連（写真のバイナリ以外）を扱うテーブル */
  get dataTables() {
    return [this.memories, this.music, this.groups, this.memoryMusic, this.memoryGroups, this.relations, this.photos, this.folders]
  }
}

export const db = new ArchiveDB()

export function newId(): string {
  return crypto.randomUUID()
}

export function nowIso(): string {
  return new Date().toISOString()
}
