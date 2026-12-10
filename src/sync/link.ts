/**
 * Google とつなぐ手順（デバイスフロー）の進み具合。
 *
 * 画面に出したコードが入力されるまで、決まった間隔で確かめる。
 * 設定の画面を離れても続け、アプリを開き直しても続きから確かめられるよう、
 * コードを syncState に置いておく（期限が切れるか、つながるか、やめるまで）。
 */
import type { ArchiveDB } from '../db/db'
import { NetworkError } from './drive'
import type { SyncEngine } from './engine'
import type { DeviceAuthorization } from './oauth'

export type LinkFailure = 'denied' | 'expired' | 'no_drive' | 'error'

export type LinkState =
  | { step: 'idle' }
  /** コードを発行してもらっている */
  | { step: 'starting' }
  /** コードを表示して、入力されるのを待っている */
  | { step: 'code'; authz: DeviceAuthorization; offline: boolean }
  | { step: 'failed'; reason: LinkFailure; message: string }
  /** つながった（次は合言葉。画面は同期の状態に従う） */
  | { step: 'linked' }

const KEY = 'linking'

const FAILURE_MESSAGE: Record<Exclude<LinkFailure, 'error'>, string> = {
  denied: 'Google の画面で許可されませんでした。もう一度つなぐときは、最後に「許可」（または「続行」）を押してください。',
  expired: 'コードの有効期限が切れました。もう一度つないでください。',
  no_drive:
    'Google ドライブへのアクセスが許可されませんでした。もう一度つなぎ、Google の画面で Google ドライブの項目にチェックを入れたまま進めてください。',
}

export interface LinkFlowOptions {
  /** つながったときに呼ぶ（同じ同期につなぎ直したときは、すぐ同期を始めるため） */
  onLinked?: () => void
  now?: () => number
}

export class LinkFlow {
  private readonly engine: SyncEngine
  private readonly db: ArchiveDB
  private readonly onLinked: () => void
  private readonly now: () => number
  private state: LinkState = { step: 'idle' }
  private readonly listeners = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | null = null
  /** 確かめる間隔（秒） */
  private interval = 5
  private polling = false
  /** start・cancel のたびに増やし、古い処理の結果を捨てる */
  private generation = 0

  constructor(engine: SyncEngine, db: ArchiveDB, options: LinkFlowOptions = {}) {
    this.engine = engine
    this.db = db
    this.onLinked = options.onLinked ?? (() => {})
    this.now = options.now ?? (() => Date.now())
  }

  getState = (): LinkState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private set(state: LinkState) {
    this.state = state
    for (const l of this.listeners) l()
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private schedule(ms: number) {
    this.clearTimer()
    this.timer = setTimeout(() => {
      this.timer = null
      void this.poll()
    }, ms)
  }

  /** 起動時：つなぐ途中だったら、続きから確かめる */
  async resume(): Promise<void> {
    if (this.state.step !== 'idle') return
    const gen = this.generation
    const saved = (await this.db.syncState.get(KEY))?.value as DeviceAuthorization | undefined
    if (!saved || gen !== this.generation || this.state.step !== 'idle') return
    if (saved.expiresAt <= this.now()) {
      await this.db.syncState.delete(KEY)
      return
    }
    this.interval = saved.interval
    this.set({ step: 'code', authz: saved, offline: false })
    this.schedule(0)
  }

  /** コードを発行してもらい、入力されるのを待ち始める */
  async start(): Promise<void> {
    this.clearTimer()
    const gen = ++this.generation
    this.set({ step: 'starting' })
    try {
      const authz = await this.engine.startLink()
      if (gen !== this.generation) return
      await this.db.syncState.put({ key: KEY, value: authz })
      this.interval = authz.interval
      this.set({ step: 'code', authz, offline: false })
      this.schedule(authz.interval * 1000)
    } catch (e) {
      if (gen !== this.generation) return
      this.set({
        step: 'failed',
        reason: 'error',
        message:
          e instanceof NetworkError
            ? 'Google に接続できませんでした。インターネットにつながっているか確かめて、もう一度お試しください。'
            : e instanceof Error
              ? e.message
              : 'Google に接続できませんでした。',
      })
    }
  }

  /** やめる（入力を待つのをやめ、コードを忘れる） */
  async cancel(): Promise<void> {
    this.generation++
    this.clearTimer()
    this.set({ step: 'idle' })
    await this.db.syncState.delete(KEY)
  }

  /** アプリに戻ったときなど：待たずに確かめる */
  checkNow() {
    if (this.state.step === 'code' && !this.polling) this.schedule(0)
  }

  private async fail(gen: number, reason: LinkFailure, message?: string) {
    if (gen !== this.generation) return
    this.clearTimer()
    await this.db.syncState.delete(KEY)
    if (gen !== this.generation) return
    this.set({ step: 'failed', reason, message: message ?? FAILURE_MESSAGE[reason as Exclude<LinkFailure, 'error'>] })
  }

  private async poll() {
    const state = this.state
    if (state.step !== 'code' || this.polling) return
    const gen = this.generation
    if (state.authz.expiresAt <= this.now()) return this.fail(gen, 'expired')
    this.polling = true
    try {
      const result = await this.engine.pollLink(state.authz)
      if (gen !== this.generation) return
      switch (result.status) {
        case 'pending':
          if (state.offline) this.set({ ...state, offline: false })
          this.schedule(this.interval * 1000)
          break
        case 'slow_down':
          this.interval += 5
          this.schedule(this.interval * 1000)
          break
        case 'denied':
        case 'expired':
        case 'no_drive':
          await this.fail(gen, result.status)
          break
        case 'linked':
          this.clearTimer()
          await this.db.syncState.delete(KEY)
          if (gen !== this.generation) return
          this.set({ step: 'linked' })
          this.onLinked()
          break
      }
    } catch (e) {
      if (gen !== this.generation) return
      if (e instanceof NetworkError) {
        // オフラインの間は待ち続ける（コードの期限までは有効）
        this.set({ ...state, offline: true })
        this.schedule(this.interval * 1000)
      } else {
        await this.fail(gen, 'error', e instanceof Error ? e.message : 'Google とつなげませんでした。')
      }
    } finally {
      this.polling = false
    }
  }
}
