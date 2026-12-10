/**
 * 同期のタイミング（ブラウザで動かす部分）。
 *
 * - 起動したとき・アプリに戻ったとき・オンラインに戻ったとき・開いている間は3分ごと・「今すぐ同期」
 * - データが変わったら約1秒後に変更を見つけて版を付け（変更した時刻に近い版になる）、約4秒後に同期する
 * - アプリを閉じる・ほかのアプリに切り替えるときに送っていない変更があれば、すぐ送る
 * - 失敗したら間隔をあけて再試行する（最大10分）
 * - 同時に動くのは1つだけ（PC で複数のタブ・ウィンドウを開いていても Web Locks で1つ）
 */
import Dexie from 'dexie'
import type { ArchiveDB } from '../db/db'
import type { SyncEngine } from './engine'
import { getDeviceId, scanChanges } from './local'

const SCAN_DELAY = 1_000
const SYNC_AFTER_CHANGE = 4_000
const INTERVAL = 3 * 60_000
const BACKOFF = [15_000, 30_000, 60_000, 120_000, 300_000, 600_000]
/** 変更の見つけ方の対象（まとまりを構成するテーブル） */
const DATA_TABLES = ['memories', 'music', 'groups', 'folders', 'relations', 'memoryMusic', 'memoryGroups', 'photos']

type LockResult<T> = T | 'busy'

async function withLock<T>(name: string, fn: () => Promise<T>): Promise<LockResult<T>> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (!locks) return fn()
  return locks.request(name, { ifAvailable: true }, async (lock) => (lock ? fn() : 'busy'))
}

export class SyncScheduler {
  private readonly engine: SyncEngine
  private readonly db: ArchiveDB
  private timer: ReturnType<typeof setTimeout> | null = null
  private dueAt = 0
  private scanTimer: ReturnType<typeof setTimeout> | null = null
  private interval: ReturnType<typeof setInterval> | null = null
  private running = false
  private again = false
  private failures = 0
  private started = false
  /** 同期と同時に行えない操作の最中（runExclusive） */
  private paused = 0
  private readonly cleanups: (() => void)[] = []

  constructor(engine: SyncEngine, db: ArchiveDB) {
    this.engine = engine
    this.db = db
  }

  /** 起動時に1回呼ぶ */
  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    await this.engine.restoreStatus()
    if (this.engine.getStatus().phase === 'unavailable') return
    this.listen()
    if (await this.engine.isEnabled()) this.request(0)
  }

  stop() {
    for (const c of this.cleanups.splice(0)) c()
    if (this.timer) clearTimeout(this.timer)
    if (this.scanTimer) clearTimeout(this.scanTimer)
    if (this.interval) clearInterval(this.interval)
    this.started = false
  }

  private listen() {
    const onVisibility = () => {
      if (document.visibilityState === 'visible') this.request(0)
      else void this.flush()
    }
    const onOnline = () => this.request(0)
    const onPageHide = () => void this.flush()
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('online', onOnline)
    window.addEventListener('pagehide', onPageHide)
    this.cleanups.push(() => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('pagehide', onPageHide)
    })

    // データの変更（ほかのタブでの変更も届く）
    const prefix = `idb://${this.db.name}/`
    const onMutated = (parts: Record<string, unknown>) => {
      const touched = Object.keys(parts).some((k) => k.startsWith(prefix) && DATA_TABLES.includes(k.slice(prefix.length).split('/')[0]))
      if (touched) this.scheduleScan()
    }
    Dexie.on('storagemutated', onMutated)
    this.cleanups.push(() => Dexie.on.storagemutated.unsubscribe(onMutated))

    this.interval = setInterval(() => {
      if (document.visibilityState === 'visible') this.request(0)
    }, INTERVAL)
  }

  /** データが変わったら、少し待ってから変更を見つけて版を付ける */
  private scheduleScan() {
    if (this.scanTimer) clearTimeout(this.scanTimer)
    this.scanTimer = setTimeout(() => {
      this.scanTimer = null
      void this.scan()
    }, SCAN_DELAY)
  }

  private async scan() {
    try {
      const deviceId = await getDeviceId(this.db)
      if (!deviceId) return // 同期を一度も始めていない
      const result = await scanChanges(this.db, deviceId)
      if (result.created + result.changed + result.deleted > 0 && (await this.engine.isEnabled())) {
        this.request(SYNC_AFTER_CHANGE)
      }
    } catch {
      // 次の同期でもう一度見つける
    }
  }

  /** delay ミリ秒後に同期する（すでにそれより早く予定があればそのまま） */
  request(delay: number) {
    const due = Date.now() + delay
    if (this.timer && this.dueAt <= due) return
    if (this.timer) clearTimeout(this.timer)
    this.dueAt = due
    this.timer = setTimeout(() => {
      this.timer = null
      void this.run(true)
    }, delay)
  }

  private lockName() {
    return `fondant-step-sync:${this.engine.config.ns}`
  }

  /**
   * 同期と同時に行えない操作（同期をやめる・やり直すなど）を行う。
   * 実行中の同期は区切りのよいところでやめ、終わるまで新しい同期を始めない。
   * ほかのタブ・ウィンドウが同期していれば、終わるのを待つ（待つときは onWait で知らせる）。
   */
  async runExclusive<T>(fn: () => Promise<T>, onWait?: () => void): Promise<T> {
    this.paused++
    this.engine.holdCycles()
    try {
      const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
      if (!locks) return await fn()
      const first = await locks.request(this.lockName(), { ifAvailable: true }, async (lock) =>
        lock ? { value: await fn() } : null,
      )
      if (first) return first.value
      onWait?.()
      return await locks.request(this.lockName(), async () => fn())
    } finally {
      this.paused--
      if (!this.paused) this.engine.allowCycles()
    }
  }

  /** 今すぐ同期する（「今すぐ同期」ボタン） */
  async syncNow(): Promise<void> {
    this.failures = 0
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    await this.run(true)
  }

  /** 送っていない変更があれば、すぐ送る（アプリを閉じるとき） */
  private async flush() {
    try {
      if (!(await this.engine.isEnabled())) return
      const deviceId = await getDeviceId(this.db)
      if (deviceId) await scanChanges(this.db, deviceId)
      if (await this.engine.hasUnsentChanges()) await this.run(false)
    } catch {
      // 次に開いたときに送る
    }
  }

  private async run(pull: boolean) {
    if (this.paused) return
    if (this.running) {
      this.again = true
      return
    }
    if (!(await this.engine.isEnabled())) return
    this.running = true
    try {
      const result = await withLock(this.lockName(), () => this.engine.cycle({ pull }))
      if (result === 'busy') {
        // ほかのタブ・ウィンドウが同期している
        this.request(10_000)
        return
      }
      const phase = this.engine.getStatus().phase
      if (result.ok) {
        this.failures = 0
        if (result.pending) this.request(BACKOFF[0])
      } else if (phase === 'offline' || phase === 'error') {
        const wait = BACKOFF[Math.min(this.failures, BACKOFF.length - 1)]
        this.failures++
        this.request(wait)
      }
    } finally {
      this.running = false
      if (this.again) {
        this.again = false
        this.request(1_000)
      }
    }
  }
}
