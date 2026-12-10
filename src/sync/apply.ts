/**
 * ほかの端末の版を、この端末の DB に取り込む（1つのトランザクションで行う）。
 *
 * 順番：
 *  1. この端末の変更を見つけて版を付ける（重なりの判定を正しくするため）
 *  2. まとまりごとに取り込むかを判定する（新しい方が勝つ）
 *  3. 重なって負けるこの端末の版を「以前の内容」に、削除されるまとまりを「最近削除した記録」に残す
 *  4. 取り込む（写真のデータがまだない版は、次の回に取り込む）
 *  5. 取り込んだあとの整え（自動の版を付ける）
 *
 * 写真のデータは、呼び出す前にダウンロードして photoData に入れておくこと
 * （トランザクションの中で通信や暗号の処理を待つことはできない）。
 */
import {
  type Aggregate,
  aggregateKey,
  aggregatePhotoIds,
  buildAggregates,
  hashAggregate,
  normalizeAggregate,
  removeAggregate,
  writeAggregate,
} from '../db/aggregates'
import { type ArchiveDB, nowIso, type SyncMetaRow } from '../db/db'
import { loadSnapshot } from '../db/repo'
import { captureHistory, captureTrash, releasePhotoData } from '../db/trash'
import { checkIntegrity } from './integrity'
import { baseFor, readClock, type ScanResult, scanInTx, scanTables, type SyncItem, writeClock } from './local'
import { planPull } from './merge'
import { autoStamp, observe, stampClock } from './stamp'

export interface ApplyOptions {
  deviceId: string
  /** ほかの端末の版（キーごとに最も新しいもの。collectRemote の結果） */
  remote: Map<string, SyncItem>
  /** ドライブにない写真の ID（データがなくても取り込む） */
  missingPhotos?: Set<string>
  nowMs?: number
}

export interface ApplyResult {
  /** 取り込んだ版の数（内容） */
  applied: number
  /** ほかの端末で削除されたため、この端末から削除したまとまりの数 */
  deleted: number
  /** 重なって「以前の内容」に残したこの端末の版の数 */
  conflicts: number
  /** 写真のデータがまだないため、取り込まなかったまとまりのキー */
  pending: string[]
  /** 取り込んだあとの整えで変えたまとまりの数 */
  fixed: number
  /** 取り込む前の変更の見つけ方の結果 */
  scan: Pick<ScanResult, 'created' | 'changed' | 'deleted'>
}

/** 取り込みのトランザクションに含めるテーブル */
export function applyTables(db: ArchiveDB) {
  return [...scanTables(db), db.photoData, db.trash, db.history, db.settings]
}

function sameIds(a: string[], b: string[]): boolean {
  const set = new Set(b)
  return a.every((id) => set.has(id))
}

export async function applyRemote(db: ArchiveDB, options: ApplyOptions): Promise<ApplyResult> {
  const { deviceId, remote, missingPhotos = new Set<string>(), nowMs = Date.now() } = options
  return db.transaction('rw', applyTables(db), async () => {
    const now = new Date(nowMs).toISOString()
    const scan = await scanInTx(db, deviceId, nowMs)
    const plan = planPull(scan.meta, remote, deviceId)

    const photoKeys = new Set((await db.photoData.toCollection().primaryKeys()).map(String))
    const available = (agg: Aggregate) => aggregatePhotoIds(agg).every((id) => photoKeys.has(id) || missingPhotos.has(id))

    const takeData: { item: SyncItem & { data: Aggregate }; conflict: boolean }[] = []
    const takeTombs: SyncItem[] = []
    const pending: string[] = []
    for (const { item, decision } of plan) {
      if (item.d || !item.data) takeTombs.push(item)
      else if (available(item.data)) {
        takeData.push({ item: { ...item, data: normalizeAggregate(item.data) }, conflict: decision === 'take-conflict' })
      } else pending.push(item.k)
    }

    // 書き換える前に、負けるこの端末の版と、削除されるまとまりを残す
    let conflicts = 0
    for (const { item, conflict } of takeData) {
      if (conflict && scan.aggregates.has(item.k)) {
        if (await captureHistory(db, item.k, 'conflict', now)) conflicts++
      }
    }
    const incoming = new Map(takeData.map(({ item }) => [item.k, item.data]))
    for (const item of takeTombs) {
      const current = scan.aggregates.get(item.k)
      if (!current || current.kind === 'r') continue
      if (item.i) {
        // 重複していた曲をまとめた：写真がまとめた先に移っていれば残さない
        const photos = aggregatePhotoIds(current)
        const survivor = incoming.get(item.i) ?? scan.aggregates.get(item.i)
        if (photos.length && !(survivor && sameIds(photos, aggregatePhotoIds(survivor)))) {
          await captureTrash(db, item.k, 'merged', now)
        }
      } else {
        await captureTrash(db, item.k, 'remote', now)
      }
    }

    // 取り込む（内容 → 削除の順。写真をまとめた先に移した曲を先に書くため）
    const removedPhotos: string[] = []
    const metaUpdates = new Map<string, SyncMetaRow>()
    for (const { item } of takeData) {
      removedPhotos.push(...(await writeAggregate(db, item.data)))
      const row: SyncMetaRow = { key: item.k, v: item.v, b: item.b, h: hashAggregate(item.data) }
      if (item.a) row.a = 1
      metaUpdates.set(item.k, row)
    }
    let deleted = 0
    for (const item of takeTombs) {
      if (scan.aggregates.has(item.k)) {
        removedPhotos.push(...(await removeAggregate(db, item.k)))
        deleted++
      }
      const row: SyncMetaRow = { key: item.k, v: item.v, b: item.b, h: '', d: 1 }
      if (item.a) row.a = 1
      if (item.i) row.i = item.i
      metaUpdates.set(item.k, row)
    }

    // 取り込んだあとの整え
    let fixed = 0
    if (takeData.length || deleted) {
      const meta = new Map(scan.meta)
      for (const [key, row] of metaUpdates) meta.set(key, row)
      const into = new Map<string, string>()
      for (const row of meta.values()) if (row.d && row.i) into.set(row.key, row.i)
      const local = buildAggregates(await loadSnapshot(db))
      const result = checkIntegrity({ local, pending: new Set(pending), into })
      for (const agg of result.puts) {
        const key = aggregateKey(agg)
        const prev = meta.get(key)
        if (!prev) continue
        removedPhotos.push(...(await writeAggregate(db, agg)))
        const row: SyncMetaRow = { key, v: autoStamp(prev.v, deviceId), b: baseFor(prev, deviceId), h: hashAggregate(agg), a: 1 }
        meta.set(key, row)
        metaUpdates.set(key, row)
        fixed++
      }
      for (const r of result.removes) {
        const prev = meta.get(r.key)
        if (!prev) continue
        if (r.keepInTrash) await captureTrash(db, r.key, 'merged', now)
        removedPhotos.push(...(await removeAggregate(db, r.key)))
        const row: SyncMetaRow = { key: r.key, v: autoStamp(prev.v, deviceId), b: baseFor(prev, deviceId), h: '', d: 1, a: 1 }
        if (r.into) row.i = r.into
        meta.set(r.key, row)
        metaUpdates.set(r.key, row)
        fixed++
      }
    }

    if (metaUpdates.size) await db.syncMeta.bulkPut([...metaUpdates.values()])
    await releasePhotoData(db, removedPhotos)

    // 見た版より、以後に作る版が新しくなるように時計を合わせる
    let clock = await readClock(db)
    const before = clock
    for (const item of remote.values()) clock = observe(clock, stampClock(item.v))
    if (clock !== before) await writeClock(db, clock)

    if (takeData.length || deleted || fixed) await db.settings.put({ key: 'lastChangeAt', value: nowIso() })
    return {
      applied: takeData.length,
      deleted,
      conflicts,
      pending,
      fixed,
      scan: { created: scan.created, changed: scan.changed, deleted: scan.deleted },
    }
  })
}

/** 取り込む前に、写真のデータが必要な版（この端末にデータのない写真の ID） */
export async function photosToFetch(db: ArchiveDB, remote: Map<string, SyncItem>, deviceId: string): Promise<string[]> {
  const meta = new Map((await db.syncMeta.toArray()).map((r) => [r.key, r]))
  const have = new Set((await db.photoData.toCollection().primaryKeys()).map(String))
  const need = new Set<string>()
  for (const { item } of planPull(meta, remote, deviceId)) {
    if (item.d || !item.data) continue
    for (const id of aggregatePhotoIds(item.data)) if (!have.has(id)) need.add(id)
  }
  return [...need]
}
