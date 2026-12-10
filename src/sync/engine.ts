/**
 * 同期の実行：Google とのつながり・合言葉・取り込み・送信。
 *
 * 1回の同期（cycle）：
 *   1. ドライブの vault が、この端末の同期と同じものか確かめる（別の端末でやり直されていれば止める）
 *   2. ほかの端末の同期ファイルのうち、変わったものを読み、写真のデータを取得してから取り込む
 *   3. この端末の変更があれば、写真（まだドライブにないもの）→ 同期ファイルの順に送る
 *   4. 1日に1回、どの端末からも使われなくなった写真をドライブから消す（7日以上前のもの）
 *
 * 同期の情報は syncState テーブルに置く（バックアップに含めない）。
 */
import { aggregatePhotoIds } from '../db/aggregates'
import type { ArchiveDB } from '../db/db'
import { contentHash } from '../domain/hash'
import { applyRemote, type ApplyResult, photosToFetch } from './apply'
import {
  checkPassphrase,
  createVault,
  DecryptError,
  parseVault,
  rewrapVault,
  unlockVault,
  type VaultFile,
  WrongPassphraseError,
} from './crypto'
import { API_DISABLED_MESSAGE, AuthError, type DriveApi, DriveError, type DriveFile, googleDrive, NetworkError } from './drive'
import {
  deviceLabel,
  openPhoto,
  openState,
  photoFileName,
  sealPhoto,
  sealState,
  STATE_FORMAT,
  STATE_FORMAT_VERSION,
  StateFormatError,
  stateFileName,
  vaultFileName,
} from './format'
import { ensureDeviceId, getDeviceId, localItems, scanChanges, type SyncItem } from './local'
import { collectRemote } from './merge'
import {
  type DeviceAuthorization,
  type GoogleClient,
  pollDeviceAuthorization,
  type PollResult,
  refreshAccessToken,
  revokeToken,
  startDeviceAuthorization,
  type TokenSet,
} from './oauth'
import { isDeviceId } from './stamp'

export interface SyncConfig {
  /** ドライブのファイル名の頭（公開版 fs1、試験版 fs1test） */
  ns: string
  /** Google の OAuth クライアント。null ならこの版では同期を使えない */
  client: GoogleClient | null
  appVersion: string
}

export interface SyncDeps {
  /** ドライブ（テストでは模擬を渡す） */
  drive?: DriveApi
  fetch?: typeof fetch
  now?: () => number
  /** 合言葉から鍵を作る回数（テスト用） */
  kdfIterations?: number
}

export type SyncPhase =
  | 'unavailable'
  | 'off'
  | 'needs-passphrase'
  | 'needs-new-passphrase'
  | 'vault-changed'
  | 'relink'
  | 'idle'
  | 'syncing'
  | 'offline'
  | 'error'
  | 'update-required'

export interface SyncStatus {
  phase: SyncPhase
  /** つないだ Google アカウント */
  email: string | null
  lastSyncAt: string | null
  /** 写真の送受信の進み具合 */
  progress: { done: number; total: number; label: string } | null
  /** 状態の説明・誤りの内容 */
  message: string | null
}

export interface CycleResult {
  ok: boolean
  pulled?: ApplyResult
  pushed?: boolean
  /** 写真のデータがまだ取り込めていない（次の回に続きを行う） */
  pending?: number
}

interface AuthState {
  refreshToken: string
  email: string | null
  linkedAt: string
}

interface VaultState {
  vaultId: string
  key: CryptoKey
  fileId: string
  version: string
}

/** 読んだほかの端末の同期ファイル */
export interface RemoteRecord {
  fileId: string
  version: string
  /** 取り込みきれていない（次の回にもう一度読む） */
  dirty: boolean
  label: string
  savedAt: string
  /** 読めなかった項目の数 */
  skipped: number
  /** ファイルを読めなかった（変わるまで読み直さない） */
  unreadable?: boolean
  /** 新しい版のアプリで作られていて読めなかった */
  newer?: boolean
}

export interface PushState {
  vaultId: string
  fileId: string | null
  /** 送った内容の版の要約 */
  digest: string
  /** 送った同期ファイルが参照している写真 */
  photoIds: string[]
  at: string
}

/** 同期を途中でやめた（同期をやめる・やり直すとき） */
export class SyncAbortedError extends Error {
  constructor() {
    super('同期を途中でやめました')
    this.name = 'SyncAbortedError'
  }
}

const DAY = 86_400_000
const PHOTO_GC_AGE = 7 * DAY
const PHOTO_BATCH = 20

const utf8 = new TextEncoder()
const fromUtf8 = new TextDecoder()

/** 先に作られた vault（同時に作られたときも、どの端末でも同じものを選ぶ） */
function oldest(files: DriveFile[]): DriveFile | undefined {
  return [...files].sort((a, b) =>
    a.createdTime !== b.createdTime ? (a.createdTime < b.createdTime ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  )[0]
}

function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

export class SyncEngine {
  readonly db: ArchiveDB
  readonly config: SyncConfig
  private readonly drive: DriveApi
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly kdfIterations: number | undefined
  private token: { value: string; expiresAt: number } | null = null
  /** この起動のあいだに、送った写真がドライブにあるかを確かめたか */
  private photosVerified = false
  /** データのない写真を、最後にドライブから取り直そうとした時刻 */
  private lastRepairAt = 0
  /** 実行中の同期を、区切りのよいところでやめる */
  private aborting = false
  private status: SyncStatus = { phase: 'off', email: null, lastSyncAt: null, progress: null, message: null }
  private readonly listeners = new Set<(s: SyncStatus) => void>()

  constructor(db: ArchiveDB, config: SyncConfig, deps: SyncDeps = {}) {
    this.db = db
    this.config = config
    this.fetchImpl = deps.fetch ?? ((...args) => fetch(...args))
    this.now = deps.now ?? (() => Date.now())
    this.kdfIterations = deps.kdfIterations
    this.drive = deps.drive ?? googleDrive((refresh) => this.accessToken(refresh), this.fetchImpl)
    if (!config.client && !deps.drive) this.status = { ...this.status, phase: 'unavailable' }
  }

  // ───────────────────────── 状態 ─────────────────────────

  private async get<T>(key: string): Promise<T | undefined> {
    return (await this.db.syncState.get(key))?.value as T | undefined
  }

  private async put(key: string, value: unknown): Promise<void> {
    await this.db.syncState.put({ key, value })
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString()
  }

  getStatus(): SyncStatus {
    return this.status
  }

  subscribe(listener: (s: SyncStatus) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** 実行中の同期を区切りのよいところでやめ、allowCycles() を呼ぶまで新しい同期を始めない */
  holdCycles() {
    this.aborting = true
  }

  allowCycles() {
    this.aborting = false
  }

  private checkAbort() {
    if (this.aborting) throw new SyncAbortedError()
  }

  private setStatus(patch: Partial<SyncStatus>) {
    this.status = { ...this.status, ...patch }
    for (const l of this.listeners) l(this.status)
    // ほかのタブ・ウィンドウにも見えるように DB にも置く（失敗しても同期は続ける）
    this.put('status', this.status).catch(() => {})
  }

  /** 同期を使っているか（Google とつながり、合言葉を入れ終えている） */
  async isEnabled(): Promise<boolean> {
    const [enabled, auth, vault] = await Promise.all([
      this.get<boolean>('enabled'),
      this.get<AuthState>('auth'),
      this.get<VaultState>('vault'),
    ])
    return enabled === true && !!auth && !!vault
  }

  async isLinked(): Promise<boolean> {
    return !!(await this.get<AuthState>('auth'))
  }

  async email(): Promise<string | null> {
    return (await this.get<AuthState>('auth'))?.email ?? null
  }

  /** 読んだほかの端末の同期ファイル（画面に出す） */
  async remoteDevices(): Promise<Record<string, RemoteRecord>> {
    return (await this.get<Record<string, RemoteRecord>>('remote')) ?? {}
  }

  /** 起動時：保存してある状態から、いまの段階を決める */
  async restoreStatus(): Promise<SyncStatus> {
    if (this.status.phase === 'unavailable') return this.status
    const [saved, auth, vault, enabled] = await Promise.all([
      this.get<SyncStatus>('status'),
      this.get<AuthState>('auth'),
      this.get<VaultState>('vault'),
      this.get<boolean>('enabled'),
    ])
    const lastSyncAt = saved?.lastSyncAt ?? null
    const email = auth?.email ?? null
    if (!auth) this.setStatus({ phase: 'off', email: null, lastSyncAt, progress: null, message: null })
    else if (!vault || !enabled) {
      const phase = saved?.phase === 'needs-new-passphrase' ? 'needs-new-passphrase' : 'needs-passphrase'
      this.setStatus({ phase, email, lastSyncAt, progress: null, message: null })
    } else if (saved && ['relink', 'vault-changed', 'update-required'].includes(saved.phase)) {
      this.setStatus({ ...saved, email, progress: null })
    } else this.setStatus({ phase: 'idle', email, lastSyncAt, progress: null, message: null })
    return this.status
  }

  // ───────────────────────── Google とのつながり ─────────────────────────

  private client(): GoogleClient {
    if (!this.config.client) throw new Error('この版のアプリでは同期を使えません')
    return this.config.client
  }

  /** アクセストークン（期限が近ければ取り直す） */
  private async accessToken(refresh = false): Promise<string> {
    if (!refresh && this.token && this.token.expiresAt - 60_000 > this.now()) return this.token.value
    const auth = await this.get<AuthState>('auth')
    if (!auth) throw new AuthError('Google とつながっていません')
    const next = await refreshAccessToken(this.client(), auth.refreshToken, this.fetchImpl, this.now())
    this.token = { value: next.accessToken, expiresAt: next.expiresAt }
    return next.accessToken
  }

  /** つなぐ：コードを発行してもらう */
  async startLink(): Promise<DeviceAuthorization> {
    return startDeviceAuthorization(this.client(), this.fetchImpl, this.now())
  }

  /** つなぐ：コードが入力されたかを確かめる。つながったら、次に合言葉を決めるか入れるかを返す */
  async pollLink(authz: DeviceAuthorization): Promise<PollResult | { status: 'linked'; next: 'create' | 'unlock' }> {
    const result = await pollDeviceAuthorization(this.client(), authz.deviceCode, this.fetchImpl, this.now())
    if (result.status !== 'ok') return result
    return { status: 'linked', next: await this.linkWithTokens(result.tokens) }
  }

  /** トークンを保存し、ドライブに同期のデータがあるかを返す */
  async linkWithTokens(tokens: TokenSet): Promise<'create' | 'unlock'> {
    await ensureDeviceId(this.db)
    await this.put('auth', { refreshToken: tokens.refreshToken, email: tokens.email, linkedAt: this.nowIso() } satisfies AuthState)
    this.token = { value: tokens.accessToken, expiresAt: tokens.expiresAt }
    let found: { file: DriveFile; vault: VaultFile } | null
    try {
      found = await this.findVault()
    } catch {
      // つながりは保存した。ドライブを確かめられなかったので、合言葉を入れるときに改めて確かめる
      this.setStatus({ phase: 'needs-passphrase', email: tokens.email, message: null })
      return 'unlock'
    }
    const vault = await this.get<VaultState>('vault')
    if (found && vault && found.vault.vaultId === vault.vaultId) {
      // つなぎ直し（同じ同期）：合言葉は不要
      await this.put('enabled', true)
      this.setStatus({ phase: 'idle', email: tokens.email, message: null })
      return 'unlock'
    }
    this.setStatus({ phase: found ? 'needs-passphrase' : 'needs-new-passphrase', email: tokens.email, message: null })
    return found ? 'unlock' : 'create'
  }

  // ───────────────────────── 合言葉 ─────────────────────────

  private async findVault(): Promise<{ file: DriveFile; vault: VaultFile } | null> {
    const file = oldest(await this.drive.list({ ns: this.config.ns, kind: 'vault' }))
    if (!file) return null
    return { file, vault: parseVault(fromUtf8.decode(await this.drive.download(file.id))) }
  }

  /** 新しく同期を始める（ドライブに同期のデータがないとき）。ほかの端末が先に始めていれば 'exists' */
  async createWithPassphrase(passphrase: string): Promise<'ok' | 'exists'> {
    const problem = checkPassphrase(passphrase)
    if (problem) throw new Error(problem)
    if (await this.findVault()) {
      this.setStatus({ phase: 'needs-passphrase' })
      return 'exists'
    }
    const { vault, key } = await createVault(passphrase, this.nowIso(), this.kdfIterations)
    const file = await this.uploadVault(vault)
    // 同時にほかの端末でも作られたら、先に作られた方を使う
    const winner = oldest(await this.drive.list({ ns: this.config.ns, kind: 'vault' }))
    if (winner && winner.id !== file.id) {
      await this.drive.remove(file.id)
      this.setStatus({ phase: 'needs-passphrase' })
      return 'exists'
    }
    await this.adoptVault(vault, key, file)
    return 'ok'
  }

  /** ほかの端末で始めた同期に加わる */
  async unlockWithPassphrase(passphrase: string): Promise<'ok' | 'wrong' | 'missing'> {
    const found = await this.findVault()
    if (!found) {
      this.setStatus({ phase: 'needs-new-passphrase' })
      return 'missing'
    }
    let key: CryptoKey
    try {
      key = await unlockVault(found.vault, passphrase)
    } catch (e) {
      if (e instanceof WrongPassphraseError) return 'wrong'
      throw e
    }
    await this.adoptVault(found.vault, key, found.file)
    return 'ok'
  }

  private async uploadVault(vault: VaultFile): Promise<DriveFile> {
    return this.drive.create(
      vaultFileName(this.config.ns),
      { ns: this.config.ns, kind: 'vault', vault: vault.vaultId },
      utf8.encode(JSON.stringify(vault)),
      'application/json',
    )
  }

  private async adoptVault(vault: VaultFile, key: CryptoKey, file: DriveFile) {
    await ensureDeviceId(this.db)
    const previous = await this.get<VaultState>('vault')
    await this.db.transaction('rw', this.db.syncState, async () => {
      await this.put('vault', { vaultId: vault.vaultId, key, fileId: file.id, version: file.version } satisfies VaultState)
      if (previous?.vaultId !== vault.vaultId) {
        // 別の同期になった：ほかの端末のファイルを読み直し、自分のファイルも送り直す
        await this.db.syncState.bulkDelete(['remote', 'push'])
      }
      await this.put('enabled', true)
    })
    this.photosVerified = false
    this.setStatus({ phase: 'idle', email: await this.email(), message: null })
  }

  /** 合言葉を変える（ほかの端末はそのまま同期を続けられる） */
  async changePassphrase(current: string, next: string): Promise<'ok' | 'wrong'> {
    const problem = checkPassphrase(next)
    if (problem) throw new Error(problem)
    const local = await this.get<VaultState>('vault')
    const found = await this.findVault()
    if (!local || !found || found.vault.vaultId !== local.vaultId) throw new Error('同期のデータが変わっています。同期の状態を確かめてください')
    let updated: VaultFile
    try {
      updated = await rewrapVault(found.vault, current, next, this.nowIso())
    } catch (e) {
      if (e instanceof WrongPassphraseError) return 'wrong'
      throw e
    }
    const file = await this.drive.update(found.file.id, utf8.encode(JSON.stringify(updated)), 'application/json')
    await this.put('vault', { ...local, fileId: file.id, version: file.version } satisfies VaultState)
    return 'ok'
  }

  /**
   * 同期をやり直す（合言葉を忘れたときなど）：ドライブの同期データをすべて消し、
   * 新しい合言葉で、この端末の記録から作り直す。ほかの端末は新しい合言葉を入れると、手元の記録を合わせて再開する。
   */
  async resetWithPassphrase(passphrase: string): Promise<void> {
    const problem = checkPassphrase(passphrase)
    if (problem) throw new Error(problem)
    const files = await this.drive.list({ ns: this.config.ns })
    for (const f of files) await this.drive.remove(f.id)
    const { vault, key } = await createVault(passphrase, this.nowIso(), this.kdfIterations)
    const file = await this.uploadVault(vault)
    await this.adoptVault(vault, key, file)
  }

  /** この端末の同期をやめる（記録はこの端末に残る。ドライブのこの端末のファイルは消す） */
  async disconnect(): Promise<void> {
    const [auth, push] = await Promise.all([this.get<AuthState>('auth'), this.get<PushState>('push')])
    if (auth && push?.fileId) {
      try {
        await this.drive.remove(push.fileId)
      } catch {
        // オフラインなどで消せなくても、端末の同期はやめる
      }
    }
    if (auth) await revokeToken(auth.refreshToken, this.fetchImpl)
    await this.db.syncState.bulkDelete(['auth', 'vault', 'remote', 'push', 'enabled', 'status', 'gcAt', 'linking'])
    this.token = null
    this.photosVerified = false
    this.setStatus({ phase: 'off', email: null, progress: null, message: null })
  }

  // ───────────────────────── 1回の同期 ─────────────────────────

  /**
   * 1回の同期。pull: false なら送るだけ（アプリを閉じるときなど）。
   * 呼び出し側（scheduler）が、同時に1つしか動かないようにする。
   */
  async cycle(options: { pull?: boolean } = {}): Promise<CycleResult> {
    const pull = options.pull ?? true
    if (this.status.phase === 'unavailable' || this.aborting) return { ok: false }
    const [auth, vault, enabled] = await Promise.all([
      this.get<AuthState>('auth'),
      this.get<VaultState>('vault'),
      this.get<boolean>('enabled'),
    ])
    if (!auth || !vault || !enabled) return { ok: false }
    const deviceId = (await getDeviceId(this.db)) ?? (await ensureDeviceId(this.db))
    this.setStatus({ phase: 'syncing', message: null, email: auth.email })
    try {
      // 1. 同じ同期か確かめる
      const vaultFiles = await this.drive.list({ ns: this.config.ns, kind: 'vault' })
      const current = oldest(vaultFiles)
      if (!current) {
        this.setStatus({
          phase: 'needs-new-passphrase',
          progress: null,
          message: 'ドライブに同期のデータが見つかりません。合言葉を決めて、この端末の記録から作り直してください',
        })
        await this.put('enabled', false)
        return { ok: false }
      }
      if (current.appProperties.vault !== vault.vaultId) {
        this.setStatus({
          phase: 'vault-changed',
          progress: null,
          message: 'ほかの端末で同期がやり直されました。新しい合言葉を入れてください',
        })
        await this.put('enabled', false)
        return { ok: false }
      }

      let pulled: ApplyResult | undefined
      let pending = 0
      let updateRequired = false
      this.checkAbort()
      if (pull) {
        const r = await this.pull(deviceId, vault)
        pulled = r.result
        pending = r.pending
        updateRequired = r.updateRequired
      }
      this.checkAbort()
      const pushed = await this.push(deviceId, vault)
      this.checkAbort()
      if (pull) await this.collectGarbage(deviceId, vault).catch(() => {})

      const lastSyncAt = this.nowIso()
      if (updateRequired) {
        this.setStatus({
          phase: 'update-required',
          lastSyncAt,
          progress: null,
          message: 'ほかの端末で新しい版のアプリが使われています。このアプリを更新してください（更新するまで、その端末の変更は取り込みません）',
        })
      } else {
        this.setStatus({
          phase: 'idle',
          lastSyncAt,
          progress: null,
          message: pending ? `写真のデータを取り込みきれなかった記録が${pending}件あります。次の同期で続きを行います` : null,
        })
      }
      return { ok: true, pulled, pushed, pending }
    } catch (e) {
      this.handleError(e)
      return { ok: false }
    }
  }

  private handleError(e: unknown) {
    if (e instanceof SyncAbortedError) {
      this.setStatus({ phase: 'idle', progress: null, message: null })
    } else if (e instanceof NetworkError) {
      this.setStatus({ phase: 'offline', progress: null, message: 'インターネットにつながると同期します' })
    } else if (e instanceof AuthError) {
      this.put('enabled', false).catch(() => {})
      this.setStatus({ phase: 'relink', progress: null, message: e.message })
    } else if (e instanceof DriveError && e.quotaExceeded) {
      this.setStatus({ phase: 'error', progress: null, message: 'Google ドライブの空き容量が足りません。空きを作ると同期を再開します' })
    } else if (e instanceof DriveError && e.apiDisabled) {
      this.setStatus({ phase: 'error', progress: null, message: API_DISABLED_MESSAGE })
    } else if (e instanceof DecryptError) {
      this.setStatus({ phase: 'error', progress: null, message: e.message })
    } else {
      this.setStatus({ phase: 'error', progress: null, message: e instanceof Error ? e.message : '同期に失敗しました' })
    }
  }

  /** 写真のファイルの一覧（写真ID → ファイル） */
  private async photoIndex(): Promise<Map<string, DriveFile>> {
    const files = await this.drive.list({ ns: this.config.ns, kind: 'photo' })
    const index = new Map<string, DriveFile>()
    for (const f of files) {
      const id = f.appProperties.photo
      if (id && !index.has(id)) index.set(id, f)
    }
    return index
  }

  /** ほかの端末の同期ファイル（端末ID → ファイル。同じ端末のファイルが複数あれば新しい方） */
  private async stateFiles(): Promise<Map<string, DriveFile>> {
    const files = await this.drive.list({ ns: this.config.ns, kind: 'state' })
    const byDevice = new Map<string, DriveFile>()
    for (const f of files) {
      const dev = f.appProperties.device
      if (!isDeviceId(dev)) continue
      const known = byDevice.get(dev)
      if (!known || f.modifiedTime > known.modifiedTime) byDevice.set(dev, f)
    }
    return byDevice
  }

  private async pull(deviceId: string, vault: VaultState) {
    const files = await this.stateFiles()
    const records = await this.remoteDevices()
    const downloaded: { dev: string; file: DriveFile; items: SyncItem[]; label: string; savedAt: string; skipped: number }[] = []
    for (const [dev, file] of files) {
      if (dev === deviceId) continue
      const known = records[dev]
      if (known && known.fileId === file.id && known.version === file.version && !known.dirty) continue
      const bytes = await this.drive.download(file.id)
      try {
        const { file: state, skipped } = await openState(vault.key, vault.vaultId, dev, bytes)
        downloaded.push({ dev, file, items: state.items, label: state.device.label, savedAt: state.savedAt, skipped })
      } catch (e) {
        if (!(e instanceof StateFormatError) && !(e instanceof DecryptError)) throw e
        // 読めないファイルは取り込まない（ほかの端末のファイルは読める）。変わるまで読み直さない
        records[dev] = {
          fileId: file.id,
          version: file.version,
          dirty: false,
          label: known?.label ?? '',
          savedAt: known?.savedAt ?? '',
          skipped: 0,
          unreadable: true,
          newer: e instanceof StateFormatError && e.newer,
        }
      }
    }
    // 消えたファイル（同期をやめた端末）の記録は消す
    for (const dev of Object.keys(records)) if (!files.has(dev)) delete records[dev]

    let result: ApplyResult | undefined
    if (downloaded.length) {
      const remote = collectRemote(downloaded.map((d) => d.items))
      const need = await photosToFetch(this.db, remote, deviceId)
      const missing = new Set<string>()
      if (need.length) {
        const index = await this.photoIndex()
        let done = 0
        this.setStatus({ progress: { done, total: need.length, label: '写真を受け取っています' } })
        for (const batch of chunks(need, PHOTO_BATCH)) {
          for (const id of batch) {
            this.checkAbort()
            const f = index.get(id)
            if (!f) missing.add(id)
            else {
              try {
                const data = await openPhoto(vault.key, vault.vaultId, id, await this.drive.download(f.id))
                await this.db.photoData.put(data)
              } catch (e) {
                if ((e instanceof DriveError && e.notFound) || e instanceof DecryptError || e instanceof StateFormatError) missing.add(id)
                else throw e
              }
            }
            done++
            this.setStatus({ progress: { done, total: need.length, label: '写真を受け取っています' } })
          }
          // 受け取った分から取り込む（途中で閉じても、受け取った写真を無駄にしない）
          result = await applyRemote(this.db, { deviceId, remote, missingPhotos: missing, nowMs: this.now() })
        }
      } else {
        result = await applyRemote(this.db, { deviceId, remote, missingPhotos: missing, nowMs: this.now() })
      }
      const pending = result?.pending.length ?? 0
      for (const d of downloaded) {
        records[d.dev] = {
          fileId: d.file.id,
          version: d.file.version,
          dirty: pending > 0,
          label: d.label,
          savedAt: d.savedAt,
          skipped: d.skipped,
        }
      }
    }
    await this.put('remote', records)
    await this.repairMissingPhotos(vault)
    const pending = Object.values(records).some((r) => r.dirty) ? (result?.pending.length ?? 1) : 0
    const updateRequired = Object.values(records).some((r) => r.newer)
    return { result, pending, updateRequired }
  }

  /**
   * 写真の情報はあるのにデータがない写真（取り込んだときにドライブになかったもの）を、ドライブから取り直す。
   * 30分に1回まで。
   */
  private async repairMissingPhotos(vault: VaultState) {
    if (this.now() - this.lastRepairAt < 30 * 60_000) return
    const [metas, have] = await Promise.all([
      this.db.photos.toArray(),
      this.db.photoData.toCollection().primaryKeys(),
    ])
    const haveSet = new Set(have.map(String))
    const missing = metas.filter((p) => p.ownerType !== 'draft' && !haveSet.has(p.id)).map((p) => p.id)
    this.lastRepairAt = this.now()
    if (!missing.length) return
    const index = await this.photoIndex()
    for (const id of missing) {
      const f = index.get(id)
      if (!f) continue
      try {
        await this.db.photoData.put(await openPhoto(vault.key, vault.vaultId, id, await this.drive.download(f.id)))
      } catch (e) {
        if (!((e instanceof DriveError && e.notFound) || e instanceof DecryptError || e instanceof StateFormatError)) throw e
      }
    }
  }

  private async push(deviceId: string, vault: VaultState): Promise<boolean> {
    const scan = await scanChanges(this.db, deviceId, this.now())
    const items = localItems(scan)
    const digest = contentHash(items.map((i) => [i.k, i.v]))
    const previous = await this.get<PushState>('push')
    const photoIds = [...new Set(items.flatMap((i) => (i.data ? aggregatePhotoIds(i.data) : [])))]
    const same = previous && previous.vaultId === vault.vaultId && previous.fileId && previous.digest === digest
    if (same && this.photosVerified) return false

    // 写真：前に送ったときになかった写真（と、起動して最初の回はすべて）がドライブにあるか確かめ、なければ送る
    const sent = new Set(previous?.vaultId === vault.vaultId ? previous.photoIds : [])
    const check = this.photosVerified ? photoIds.filter((id) => !sent.has(id)) : photoIds
    if (check.length) {
      const index = await this.photoIndex()
      const upload = check.filter((id) => !index.has(id))
      let done = 0
      if (upload.length) this.setStatus({ progress: { done, total: upload.length, label: '写真を送っています' } })
      for (const id of upload) {
        this.checkAbort()
        const data = await this.db.photoData.get(id)
        if (data) {
          await this.drive.create(
            photoFileName(this.config.ns, id),
            { ns: this.config.ns, kind: 'photo', photo: id, vault: vault.vaultId },
            await sealPhoto(vault.key, vault.vaultId, data),
          )
        }
        done++
        this.setStatus({ progress: { done, total: upload.length, label: '写真を送っています' } })
      }
    }
    this.photosVerified = true
    if (same) return false

    // 同期ファイル
    const sealed = await sealState(vault.key, vault.vaultId, {
      format: STATE_FORMAT,
      version: STATE_FORMAT_VERSION,
      deviceId,
      device: { label: deviceLabel() },
      appVersion: this.config.appVersion,
      savedAt: this.nowIso(),
      items,
    })
    let fileId = previous?.vaultId === vault.vaultId ? previous.fileId : null
    let written: DriveFile | null = null
    if (fileId) {
      try {
        written = await this.drive.update(fileId, sealed)
      } catch (e) {
        if (!(e instanceof DriveError && e.notFound)) throw e
        fileId = null
      }
    }
    if (!written) {
      // 前に作ったファイルが見つからなければ探し、なければ作る（同じ端末のファイルが複数あれば1つにする）
      const mine = (await this.drive.list({ ns: this.config.ns, kind: 'state', device: deviceId })).sort((a, b) =>
        a.modifiedTime < b.modifiedTime ? 1 : -1,
      )
      for (const extra of mine.slice(1)) await this.drive.remove(extra.id)
      written = mine[0]
        ? await this.drive.update(mine[0].id, sealed)
        : await this.drive.create(
            stateFileName(this.config.ns, deviceId),
            { ns: this.config.ns, kind: 'state', device: deviceId, vault: vault.vaultId },
            sealed,
          )
    }
    await this.put('push', { vaultId: vault.vaultId, fileId: written.id, digest, photoIds, at: this.nowIso() } satisfies PushState)
    return true
  }

  /** 送っていない変更があるか */
  async hasUnsentChanges(): Promise<boolean> {
    const deviceId = await getDeviceId(this.db)
    const vault = await this.get<VaultState>('vault')
    if (!deviceId || !vault) return false
    const scan = await scanChanges(this.db, deviceId, this.now())
    const digest = contentHash(localItems(scan).map((i) => [i.k, i.v]))
    const previous = await this.get<PushState>('push')
    return !previous || previous.digest !== digest || previous.vaultId !== vault.vaultId
  }

  /** どの端末からも使われなくなった写真を、ドライブから消す（1日に1回。作られて7日以上たったもの） */
  private async collectGarbage(deviceId: string, vault: VaultState) {
    const last = await this.get<string>('gcAt')
    const now = this.now()
    if (last && now - Date.parse(last) < DAY) return
    const files = await this.stateFiles()
    // ほかの端末が同期している最中なら、次の機会にする
    if ([...files.values()].some((f) => now - Date.parse(f.modifiedTime) < 10 * 60_000 && f.appProperties.device !== deviceId)) return
    const referenced = new Set<string>()
    for (const [dev, file] of files) {
      let items: SyncItem[]
      if (dev === deviceId) {
        items = localItems(await scanChanges(this.db, deviceId, now))
      } else {
        try {
          items = (await openState(vault.key, vault.vaultId, dev, await this.drive.download(file.id))).file.items
        } catch {
          return // 読めない同期ファイルがあれば、消さない
        }
      }
      for (const item of items) if (item.data) for (const id of aggregatePhotoIds(item.data)) referenced.add(id)
    }
    if (!files.has(deviceId)) {
      for (const item of localItems(await scanChanges(this.db, deviceId, now))) {
        if (item.data) for (const id of aggregatePhotoIds(item.data)) referenced.add(id)
      }
    }
    const photos = await this.drive.list({ ns: this.config.ns, kind: 'photo' })
    for (const f of photos) {
      const id = f.appProperties.photo
      if (id && referenced.has(id)) continue
      if (now - Date.parse(f.createdTime) < PHOTO_GC_AGE) continue
      await this.drive.remove(f.id)
    }
    await this.put('gcAt', new Date(now).toISOString())
  }
}
