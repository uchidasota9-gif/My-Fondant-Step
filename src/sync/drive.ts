/**
 * Google ドライブのアプリ専用の場所（appDataFolder）とのやりとり。
 * テスト用に、同じ働きをする端末内の模擬（memoryDrive）も用意する。
 */

export interface DriveFile {
  id: string
  name: string
  createdTime: string
  modifiedTime: string
  /** ファイルが変わるたびに増える番号 */
  version: string
  size: number
  appProperties: Record<string, string>
}

export interface DriveApi {
  /** appProperties の条件に合うファイルの一覧 */
  list(props: Record<string, string>): Promise<DriveFile[]>
  download(id: string): Promise<Uint8Array<ArrayBuffer>>
  create(name: string, props: Record<string, string>, body: Uint8Array<ArrayBuffer>, mimeType?: string): Promise<DriveFile>
  update(id: string, body: Uint8Array<ArrayBuffer>, mimeType?: string): Promise<DriveFile>
  /** 削除する（すでになければ何もしない） */
  remove(id: string): Promise<void>
}

/** ドライブが返した誤り */
export class DriveError extends Error {
  readonly status: number
  readonly reason: string

  constructor(status: number, reason: string, message: string) {
    super(message)
    this.name = 'DriveError'
    this.status = status
    this.reason = reason
  }

  get notFound() {
    return this.status === 404
  }
  get quotaExceeded() {
    return this.reason === 'storageQuotaExceeded' || this.reason === 'quotaExceeded'
  }
  /** Google Cloud でこの API が有効になっていない */
  get apiDisabled() {
    return this.reason === 'accessNotConfigured' || /has not been used in project|is disabled/i.test(this.message)
  }
  /** 時間をおけば成功するかもしれない */
  get retryable() {
    return this.status >= 500 || this.status === 429 || /rateLimitExceeded/i.test(this.reason)
  }
}

/** Google Cloud で Google Drive API が有効になっていないときの説明 */
export const API_DISABLED_MESSAGE =
  'Google Cloud で「Google Drive API」が有効になっていません。Google Cloud のコンソールで有効にしてから、もう一度お試しください'

/** 通信できなかった（オフラインなど） */
export class NetworkError extends Error {
  constructor(message = 'インターネットにつながっていません') {
    super(message)
    this.name = 'NetworkError'
  }
}

/** Google へのログインがやり直しになった */
export class AuthError extends Error {
  constructor(message = 'Google とのつながりが切れました。つなぎ直してください') {
    super(message)
    this.name = 'AuthError'
  }
}

const API = 'https://www.googleapis.com/drive/v3/files'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files'
const FIELDS = 'id,name,createdTime,modifiedTime,version,size,appProperties'

type RawFile = Partial<Omit<DriveFile, 'size'>> & { size?: string | number }

function toFile(raw: RawFile): DriveFile {
  return {
    id: String(raw.id ?? ''),
    name: String(raw.name ?? ''),
    createdTime: String(raw.createdTime ?? ''),
    modifiedTime: String(raw.modifiedTime ?? ''),
    version: String(raw.version ?? ''),
    size: Number(raw.size ?? 0) || 0,
    appProperties: raw.appProperties ?? {},
  }
}

function quote(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

async function errorOf(res: Response): Promise<DriveError> {
  let reason = ''
  let message = `ドライブの処理に失敗しました（${res.status}）`
  try {
    const body = (await res.json()) as { error?: { message?: string; errors?: { reason?: string }[] } }
    reason = body.error?.errors?.[0]?.reason ?? ''
    if (body.error?.message) message = `${message}：${body.error.message}`
  } catch {
    // 本文がなければそのまま
  }
  return new DriveError(res.status, reason, message)
}

/**
 * Google ドライブ（REST API）。
 * getToken(true) はアクセストークンを取り直す（期限切れで 401 が返ったとき）。
 */
export function googleDrive(
  getToken: (refresh?: boolean) => Promise<string>,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): DriveApi {
  async function request(url: string, init: RequestInit = {}, retried = false): Promise<Response> {
    const token = await getToken(retried)
    let res: Response
    try {
      res = await fetchImpl(url, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` } })
    } catch {
      throw new NetworkError()
    }
    if (res.status === 401) {
      if (!retried) return request(url, init, true)
      throw new AuthError()
    }
    if (!res.ok) throw await errorOf(res)
    return res
  }

  return {
    async list(props) {
      const q = [
        ...Object.entries(props).map(([k, v]) => `appProperties has { key=${quote(k)} and value=${quote(v)} }`),
        'trashed = false',
      ].join(' and ')
      const files: DriveFile[] = []
      let pageToken = ''
      do {
        const params = new URLSearchParams({
          spaces: 'appDataFolder',
          q,
          fields: `nextPageToken,files(${FIELDS})`,
          pageSize: '1000',
        })
        if (pageToken) params.set('pageToken', pageToken)
        const res = await request(`${API}?${params}`)
        const body = (await res.json()) as { files?: RawFile[]; nextPageToken?: string }
        files.push(...(body.files ?? []).map(toFile))
        pageToken = body.nextPageToken ?? ''
      } while (pageToken)
      return files
    },

    async download(id) {
      const res = await request(`${API}/${encodeURIComponent(id)}?alt=media`)
      return new Uint8Array(await res.arrayBuffer())
    },

    async create(name, props, body, mimeType = 'application/octet-stream') {
      const boundary = `fs1-${crypto.randomUUID()}`
      const meta = { name, parents: ['appDataFolder'], appProperties: props, mimeType }
      const payload = new Blob([
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
        `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
        body,
        `\r\n--${boundary}--`,
      ])
      const res = await request(`${UPLOAD}?uploadType=multipart&fields=${encodeURIComponent(FIELDS)}`, {
        method: 'POST',
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body: payload,
      })
      return toFile((await res.json()) as RawFile)
    },

    async update(id, body, mimeType = 'application/octet-stream') {
      const res = await request(`${UPLOAD}/${encodeURIComponent(id)}?uploadType=media&fields=${encodeURIComponent(FIELDS)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': mimeType },
        body: new Blob([body]),
      })
      return toFile((await res.json()) as RawFile)
    },

    async remove(id) {
      try {
        await request(`${API}/${encodeURIComponent(id)}`, { method: 'DELETE' })
      } catch (e) {
        if (e instanceof DriveError && e.notFound) return
        throw e
      }
    },
  }
}

// ───────────────────────── テスト用の模擬 ─────────────────────────

export interface MemoryDrive extends DriveApi {
  files: Map<string, { meta: DriveFile; body: Uint8Array<ArrayBuffer> }>
  /** 次の操作で失敗させる（テスト用） */
  failNext: (op: keyof DriveApi, error: Error) => void
  /** 操作の回数（テスト用） */
  calls: Record<keyof DriveApi, number>
}

export function memoryDrive(clock: () => number = () => Date.now()): MemoryDrive {
  const files = new Map<string, { meta: DriveFile; body: Uint8Array<ArrayBuffer> }>()
  const failures = new Map<keyof DriveApi, Error>()
  const calls: Record<keyof DriveApi, number> = { list: 0, download: 0, create: 0, update: 0, remove: 0 }
  let seq = 0
  const fail = (op: keyof DriveApi) => {
    calls[op]++
    const error = failures.get(op)
    if (error) {
      failures.delete(op)
      throw error
    }
  }
  const copy = (b: Uint8Array) => new Uint8Array(b)
  return {
    files,
    calls,
    failNext: (op, error) => failures.set(op, error),
    async list(props) {
      fail('list')
      return [...files.values()]
        .filter(({ meta }) => Object.entries(props).every(([k, v]) => meta.appProperties[k] === v))
        .map(({ meta }) => ({ ...meta, appProperties: { ...meta.appProperties } }))
    },
    async download(id) {
      fail('download')
      const f = files.get(id)
      if (!f) throw new DriveError(404, 'notFound', 'ファイルがありません')
      return copy(f.body)
    },
    async create(name, props, body) {
      fail('create')
      const now = new Date(clock()).toISOString()
      const id = `file-${++seq}`
      const meta: DriveFile = { id, name, createdTime: now, modifiedTime: now, version: '1', size: body.length, appProperties: { ...props } }
      files.set(id, { meta, body: copy(body) })
      return { ...meta }
    },
    async update(id, body) {
      fail('update')
      const f = files.get(id)
      if (!f) throw new DriveError(404, 'notFound', 'ファイルがありません')
      const meta = {
        ...f.meta,
        modifiedTime: new Date(clock()).toISOString(),
        version: String(Number(f.meta.version) + 1),
        size: body.length,
      }
      files.set(id, { meta, body: copy(body) })
      return { ...meta }
    },
    async remove(id) {
      fail('remove')
      files.delete(id)
    },
  }
}
