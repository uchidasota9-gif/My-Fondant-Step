/**
 * E2E 用の模擬 Google（OAuth のデバイスフローと、Google ドライブのアプリ専用の場所 appDataFolder）。
 *
 * ブラウザから Google への通信をテスト側で横取りして答える（実際の Google には接続しない）。
 * 2つのブラウザ（端末）を同じ模擬につなぐと、同じ Google アカウントで同期しているのと同じ状態になる。
 * 本物と同じく、ドライブの一覧は複数のページに分けて返す（1ページの件数は本物より少なくして、続きの読み込みも確かめる）。
 */
import { randomInt } from 'node:crypto'
import type { BrowserContext, Route } from '@playwright/test'

/** E2E 用のビルドに埋め込む、模擬の OAuth クライアント（本物の値ではない） */
export const E2E_GOOGLE_CLIENT = { id: 'e2e-test-client.apps.googleusercontent.com', secret: 'e2e-test-client-secret' }

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata'
const CORS = { 'access-control-allow-origin': '*' }
/** 一覧の1ページの件数（本物は最大1000件。少なくして続きの読み込みを確かめる） */
const PAGE_SIZE = 2
const CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ'

export interface FakeFile {
  id: string
  name: string
  createdTime: string
  modifiedTime: string
  version: number
  mimeType: string
  parents: string[]
  appProperties: Record<string, string>
  body: Buffer
}

interface DeviceCode {
  userCode: string
  state: 'pending' | 'approved' | 'denied' | 'used'
}

function json(route: Route, status: number, body: unknown) {
  return route.fulfill({ status, headers: { ...CORS, 'content-type': 'application/json; charset=UTF-8' }, body: JSON.stringify(body) })
}

function driveError(route: Route, status: number, reason: string, message: string) {
  return json(route, status, { error: { code: status, message, errors: [{ domain: 'global', reason, message }] } })
}

function unescapeQuery(value: string) {
  return value.replace(/\\(.)/g, '$1')
}

/** multipart/related（メタデータの JSON とファイルの中身）を読む */
function parseMultipart(body: Buffer, boundary: string): { meta: Record<string, unknown>; data: Buffer } {
  const delimiter = Buffer.from(`\r\n--${boundary}`)
  const first = body.indexOf(`--${boundary}`)
  const metaStart = body.indexOf('\r\n\r\n', first) + 4
  const metaEnd = body.indexOf(delimiter, metaStart)
  const dataStart = body.indexOf('\r\n\r\n', metaEnd + delimiter.length) + 4
  const dataEnd = body.lastIndexOf(Buffer.from(`\r\n--${boundary}--`))
  if (first !== 0 || metaStart < 4 || metaEnd < 0 || dataStart < 4 || dataEnd < dataStart) throw new Error('multipart の形が正しくありません')
  return { meta: JSON.parse(body.subarray(metaStart, metaEnd).toString('utf8')) as Record<string, unknown>, data: body.subarray(dataStart, dataEnd) }
}

export class FakeGoogle {
  readonly email: string
  readonly files = new Map<string, FakeFile>()
  private readonly codes = new Map<string, DeviceCode>()
  private readonly accessTokens = new Set<string>()
  private readonly refreshTokens = new Set<string>()
  private seq = 0
  /** true の間は、Google への通信が届かない（オフライン） */
  offline = false

  constructor(email = 'sync-test@example.com') {
    this.email = email
  }

  /** この端末（ブラウザ）の Google への通信を、模擬につなぐ */
  async attach(context: BrowserContext) {
    await context.route('https://oauth2.googleapis.com/**', (route) => this.oauth(route))
    await context.route(/^https:\/\/www\.googleapis\.com\/(upload\/)?drive\/v3\//, (route) => this.drive(route))
  }

  /** 画面に出たコードを、Google のページで入力して許可したことにする */
  approve(userCode: string) {
    this.codeOf(userCode).state = 'approved'
  }

  /** 画面に出たコードを、Google のページで入力して拒否したことにする */
  deny(userCode: string) {
    this.codeOf(userCode).state = 'denied'
  }

  /** 名前の頭が prefix のファイル */
  filesNamed(prefix: string): FakeFile[] {
    return [...this.files.values()].filter((f) => f.name.startsWith(prefix))
  }

  private codeOf(userCode: string): DeviceCode {
    const entry = [...this.codes.values()].find((c) => c.userCode === userCode && c.state === 'pending')
    if (!entry) throw new Error(`入力を待っているコードではありません：${userCode}`)
    return entry
  }

  private next(prefix: string) {
    return `${prefix}${++this.seq}${randomInt(1e9).toString(36)}`
  }

  private newUserCode() {
    const letters = Array.from({ length: 8 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('')
    return `${letters.slice(0, 4)}-${letters.slice(4)}`
  }

  private newAccessToken() {
    const token = this.next('ya29.e2e-')
    this.accessTokens.add(token)
    return token
  }

  // ───────────────────────── OAuth ─────────────────────────

  private async oauth(route: Route) {
    if (this.offline) return route.abort('internetdisconnected')
    const req = route.request()
    const path = new URL(req.url()).pathname
    const params = new URLSearchParams(req.postData() ?? '')
    if (req.method() !== 'POST') return json(route, 405, { error: 'invalid_request' })

    if (path === '/revoke') {
      this.refreshTokens.delete(params.get('token') ?? '')
      return json(route, 200, {})
    }
    if (params.get('client_id') !== E2E_GOOGLE_CLIENT.id) return json(route, 401, { error: 'invalid_client' })

    if (path === '/device/code') {
      if (!(params.get('scope') ?? '').split(' ').includes(DRIVE_SCOPE)) return json(route, 400, { error: 'invalid_scope' })
      const deviceCode = this.next('dc-')
      const userCode = this.newUserCode()
      this.codes.set(deviceCode, { userCode, state: 'pending' })
      return json(route, 200, {
        device_code: deviceCode,
        user_code: userCode,
        verification_url: 'https://www.google.com/device',
        expires_in: 1800,
        interval: 5,
      })
    }

    if (path === '/token') {
      if (params.get('client_secret') !== E2E_GOOGLE_CLIENT.secret) return json(route, 401, { error: 'invalid_client' })
      if (params.get('grant_type') === 'refresh_token') {
        if (!this.refreshTokens.has(params.get('refresh_token') ?? '')) {
          return json(route, 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' })
        }
        return json(route, 200, { access_token: this.newAccessToken(), expires_in: 3599, scope: DRIVE_SCOPE, token_type: 'Bearer' })
      }
      if (params.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:device_code') return json(route, 400, { error: 'unsupported_grant_type' })
      const code = this.codes.get(params.get('device_code') ?? '')
      if (!code || code.state === 'used') return json(route, 400, { error: 'invalid_grant' })
      if (code.state === 'pending') return json(route, 428, { error: 'authorization_pending', error_description: 'Precondition Required' })
      if (code.state === 'denied') return json(route, 403, { error: 'access_denied', error_description: 'Forbidden' })
      code.state = 'used'
      const refreshToken = this.next('1//e2e-refresh-')
      this.refreshTokens.add(refreshToken)
      const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
      return json(route, 200, {
        access_token: this.newAccessToken(),
        refresh_token: refreshToken,
        expires_in: 3599,
        scope: `${DRIVE_SCOPE} openid https://www.googleapis.com/auth/userinfo.email`,
        token_type: 'Bearer',
        id_token: [part({ alg: 'RS256', typ: 'JWT' }), part({ email: this.email, email_verified: true }), 'signature'].join('.'),
      })
    }
    return json(route, 404, { error: 'not_found' })
  }

  // ───────────────────────── ドライブ ─────────────────────────

  private async drive(route: Route) {
    if (this.offline) return route.abort('internetdisconnected')
    const req = route.request()
    const token = ((await req.headerValue('authorization')) ?? '').replace(/^Bearer /, '')
    if (!this.accessTokens.has(token)) return driveError(route, 401, 'authError', 'Invalid Credentials')
    const url = new URL(req.url())
    const upload = url.pathname.startsWith('/upload/')
    const id = decodeURIComponent(url.pathname.replace(/^\/(upload\/)?drive\/v3\/files\/?/, ''))
    const method = req.method()
    try {
      if (!upload && method === 'GET' && !id) return await this.list(route, url)
      if (!upload && method === 'GET' && url.searchParams.get('alt') === 'media') return await this.download(route, id)
      if (upload && method === 'POST' && !id && url.searchParams.get('uploadType') === 'multipart') return await this.create(route)
      if (upload && method === 'PATCH' && id && url.searchParams.get('uploadType') === 'media') return await this.update(route, id)
      if (!upload && method === 'DELETE' && id) return await this.remove(route, id)
    } catch (e) {
      return driveError(route, 400, 'badRequest', (e as Error).message)
    }
    return driveError(route, 400, 'badRequest', `模擬のドライブで扱えない要求です：${method} ${url.pathname}`)
  }

  private view(f: FakeFile) {
    return {
      id: f.id,
      name: f.name,
      createdTime: f.createdTime,
      modifiedTime: f.modifiedTime,
      version: String(f.version),
      size: String(f.body.length),
      appProperties: f.appProperties,
    }
  }

  private async list(route: Route, url: URL) {
    // アプリ専用の場所の権限（drive.appdata）では、そこしか見られない
    if (url.searchParams.get('spaces') !== 'appDataFolder') return driveError(route, 403, 'insufficientScopes', 'spaces=appDataFolder が必要です')
    const q = url.searchParams.get('q') ?? ''
    const conditions = [...q.matchAll(/appProperties has \{ key='((?:[^'\\]|\\.)*)' and value='((?:[^'\\]|\\.)*)' \}/g)].map(
      (m) => [unescapeQuery(m[1]), unescapeQuery(m[2])] as const,
    )
    const matched = [...this.files.values()]
      .filter((f) => conditions.every(([k, v]) => f.appProperties[k] === v))
      .sort((a, b) => (a.id < b.id ? -1 : 1))
    const start = Number(url.searchParams.get('pageToken') || 0)
    const page = matched.slice(start, start + PAGE_SIZE)
    const nextPageToken = start + PAGE_SIZE < matched.length ? String(start + PAGE_SIZE) : undefined
    return json(route, 200, { files: page.map((f) => this.view(f)), ...(nextPageToken ? { nextPageToken } : {}) })
  }

  private async download(route: Route, id: string) {
    const file = this.files.get(id)
    if (!file) return driveError(route, 404, 'notFound', `File not found: ${id}.`)
    return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': file.mimeType }, body: file.body })
  }

  private async create(route: Route) {
    const req = route.request()
    const boundary = /boundary=([^;]+)/.exec((await req.headerValue('content-type')) ?? '')?.[1]
    const body = req.postDataBuffer()
    if (!boundary || !body) throw new Error('multipart の本文がありません')
    const { meta, data } = parseMultipart(body, boundary)
    const parents = (meta.parents as string[] | undefined) ?? []
    // drive.appdata の権限では、アプリ専用の場所の外には作れない
    if (!parents.includes('appDataFolder')) return driveError(route, 403, 'insufficientFilePermissions', 'appDataFolder の外には作れません')
    const now = new Date().toISOString()
    const file: FakeFile = {
      id: this.next('1e2e'),
      name: String(meta.name ?? ''),
      createdTime: now,
      modifiedTime: now,
      version: 1,
      mimeType: String(meta.mimeType ?? 'application/octet-stream'),
      parents,
      appProperties: { ...((meta.appProperties as Record<string, string> | undefined) ?? {}) },
      body: Buffer.from(data),
    }
    this.files.set(file.id, file)
    return json(route, 200, this.view(file))
  }

  private async update(route: Route, id: string) {
    const file = this.files.get(id)
    if (!file) return driveError(route, 404, 'notFound', `File not found: ${id}.`)
    file.body = Buffer.from(route.request().postDataBuffer() ?? Buffer.alloc(0))
    file.modifiedTime = new Date().toISOString()
    file.version++
    return json(route, 200, this.view(file))
  }

  private async remove(route: Route, id: string) {
    if (!this.files.delete(id)) return driveError(route, 404, 'notFound', `File not found: ${id}.`)
    return route.fulfill({ status: 204, headers: CORS })
  }
}
