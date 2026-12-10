/**
 * この端末の同期の情報：端末ID・時計・まとまりごとの版（syncMeta）。
 *
 * 変更の見つけ方：まとまりごとに内容のハッシュを前回（syncMeta.h）と比べ、違っていれば新しい版を付ける。
 * どの画面・処理（復元を含む）から変えても漏れない。なくなったまとまりには削除の印を付ける。
 */
import {
  type Aggregate,
  aggregateTables,
  aggregateTime,
  buildAggregates,
  hashAggregate,
} from '../db/aggregates'
import type { ArchiveDB, SyncMetaRow } from '../db/db'
import { loadSnapshot } from '../db/repo'
import {
  type Clock,
  clockAt,
  encodeStamp,
  isDeviceId,
  newDeviceId,
  observe,
  stampAuthor,
  stampClock,
  tick,
  ZERO_CLOCK,
} from './stamp'

/** 同期ファイルの1項目（まとまり1つ分） */
export interface SyncItem {
  /** まとまりのキー（m:<id> など） */
  k: string
  /** 版 */
  v: string
  /** もとにした版 */
  b: string | null
  /** 削除の印 */
  d?: 1
  /** 自動の版（取り込んだあとの整え） */
  a?: 1
  /** まとめた先（重複していた曲をまとめたときの削除の印） */
  i?: string
  /** 内容（削除の印にはない） */
  data?: Aggregate
}

// ───────────────────────── 端末の状態 ─────────────────────────

async function getState<T>(db: ArchiveDB, key: string): Promise<T | undefined> {
  return (await db.syncState.get(key))?.value as T | undefined
}

async function setState(db: ArchiveDB, key: string, value: unknown): Promise<void> {
  await db.syncState.put({ key, value })
}

/** 端末ID（同期を一度でも始めていれば返す） */
export async function getDeviceId(db: ArchiveDB): Promise<string | null> {
  const id = await getState<string>(db, 'deviceId')
  return isDeviceId(id) ? id : null
}

/** 端末IDを作る（すでにあればそれを返す） */
export async function ensureDeviceId(db: ArchiveDB): Promise<string> {
  return db.transaction('rw', db.syncState, async () => {
    const existing = await getDeviceId(db)
    if (existing) return existing
    const id = newDeviceId()
    await setState(db, 'deviceId', id)
    return id
  })
}

export async function readClock(db: ArchiveDB): Promise<Clock> {
  const c = await getState<Clock>(db, 'clock')
  return c && Number.isFinite(c.t) && Number.isFinite(c.c) ? c : ZERO_CLOCK
}

export async function writeClock(db: ArchiveDB, clock: Clock): Promise<void> {
  await setState(db, 'clock', clock)
}

/** 新しい版の「もとにした版」：前の版がこの端末のものなら、その「もとにした版」を引き継ぐ */
export function baseFor(prev: SyncMetaRow | undefined, deviceId: string): string | null {
  if (!prev) return null
  return stampAuthor(prev.v) === deviceId ? prev.b : prev.v
}

// ───────────────────────── 変更の見つけ方 ─────────────────────────

/** 変更の見つけ方・取り込みのトランザクションに含めるテーブル */
export function scanTables(db: ArchiveDB) {
  return [...aggregateTables(db), db.syncMeta, db.syncState]
}

export interface ScanResult {
  created: number
  changed: number
  deleted: number
  /** いまのまとまり（キー → 内容） */
  aggregates: Map<string, Aggregate>
  /** いまの版（キー → 版） */
  meta: Map<string, SyncMetaRow>
}

/**
 * 変更を見つけて版を付ける（トランザクションの中で呼ぶ。必要なテーブル：scanTables）。
 * 初めての実行では、それまでの記録に更新日時からの版を付ける（ZIP で移した同じ記録は、あとから直した方が新しくなる）。
 */
export async function scanInTx(db: ArchiveDB, deviceId: string, nowMs = Date.now()): Promise<ScanResult> {
  const [snapshot, metaRows, scanned] = await Promise.all([
    loadSnapshot(db),
    db.syncMeta.toArray(),
    getState<boolean>(db, 'scanned'),
  ])
  const aggregates = buildAggregates(snapshot)
  const meta = new Map(metaRows.map((r) => [r.key, r]))
  let clock = await readClock(db)
  const startClock = clock
  const next = () => {
    clock = tick(clock, nowMs)
    return encodeStamp(clock, deviceId)
  }
  const updates: SyncMetaRow[] = []
  let created = 0
  let changed = 0
  let deleted = 0
  for (const [key, agg] of aggregates) {
    const h = hashAggregate(agg)
    const prev = meta.get(key)
    if (prev && !prev.d && prev.h === h) continue
    let v: string
    if (!prev && !scanned) {
      const at = clockAt(aggregateTime(agg), nowMs)
      clock = observe(clock, at)
      v = encodeStamp(at, deviceId)
    } else {
      v = next()
    }
    const row: SyncMetaRow = { key, v, b: baseFor(prev, deviceId), h }
    updates.push(row)
    meta.set(key, row)
    if (!prev || prev.d) created++
    else changed++
  }
  for (const [key, prev] of [...meta]) {
    if (prev.d || aggregates.has(key)) continue
    const row: SyncMetaRow = { key, v: next(), b: baseFor(prev, deviceId), h: '', d: 1 }
    updates.push(row)
    meta.set(key, row)
    deleted++
  }
  if (updates.length) await db.syncMeta.bulkPut(updates)
  if (clock !== startClock) await writeClock(db, clock)
  if (!scanned) await setState(db, 'scanned', true)
  return { created, changed, deleted, aggregates, meta }
}

/** 変更を見つけて版を付ける */
export async function scanChanges(db: ArchiveDB, deviceId: string, nowMs = Date.now()): Promise<ScanResult> {
  // 範囲の関数は async にする（Dexie がトランザクションを保つため）
  return db.transaction('rw', scanTables(db), async () => await scanInTx(db, deviceId, nowMs))
}

/** この端末のすべてのまとまりと削除の印（同期ファイルに書く内容） */
export function localItems(scan: Pick<ScanResult, 'aggregates' | 'meta'>): SyncItem[] {
  const items: SyncItem[] = []
  for (const row of [...scan.meta.values()].sort((a, b) => (a.key < b.key ? -1 : 1))) {
    const item: SyncItem = { k: row.key, v: row.v, b: row.b }
    if (row.a) item.a = 1
    if (row.d) {
      item.d = 1
      if (row.i) item.i = row.i
    } else {
      const data = scan.aggregates.get(row.key)
      if (!data) continue
      item.data = data
    }
    items.push(item)
  }
  return items
}

/** 版の時刻（時計を合わせるため） */
export function itemClock(item: Pick<SyncItem, 'v'>): Clock {
  return stampClock(item.v)
}
