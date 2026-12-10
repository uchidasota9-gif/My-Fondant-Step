/**
 * Google へのログイン（OAuth 2.0 のデバイスフロー：「テレビと入力が限られたデバイス」用）。
 *
 * アプリに出るコードを google.com/device で入力してもらう（ほかの端末で入力してもよい）。
 * 更新トークンを端末内に保存し、以後はログインしない。
 * この方式のクライアントシークレットは秘密にできない前提の値で、アプリに埋め込む（それだけではドライブに入れない）。
 */
import { AuthError, NetworkError } from './drive'

export interface GoogleClient {
  clientId: string
  clientSecret: string
}

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata'
export const SCOPES = `${DRIVE_SCOPE} openid email`

const DEVICE_URL = 'https://oauth2.googleapis.com/device/code'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'

export interface DeviceAuthorization {
  deviceCode: string
  /** 画面に出すコード */
  userCode: string
  /** コードを入力するページ */
  verificationUrl: string
  /** コードの期限（ミリ秒） */
  expiresAt: number
  /** 確かめる間隔（秒） */
  interval: number
}

export interface TokenSet {
  accessToken: string
  /** アクセストークンの期限（ミリ秒） */
  expiresAt: number
  refreshToken: string
  /** つないだアカウント（表示用） */
  email: string | null
}

export type PollResult =
  | { status: 'pending' }
  | { status: 'slow_down' }
  | { status: 'denied' }
  | { status: 'expired' }
  | { status: 'no_drive' }
  | { status: 'ok'; tokens: TokenSet }

type Fetch = typeof fetch

async function post(fetchImpl: Fetch, url: string, params: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }> {
  let res: Response
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
    })
  } catch {
    throw new NetworkError()
  }
  let body: Record<string, unknown> = {}
  try {
    body = (await res.json()) as Record<string, unknown>
  } catch {
    // 本文がなければ空
  }
  return { status: res.status, body }
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** ID トークン（JWT）から、つないだアカウントのメールアドレスを読む（表示にだけ使う） */
export function emailFromIdToken(idToken: string): string | null {
  const part = idToken.split('.')[1]
  if (!part) return null
  try {
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='))
    const bytes = Uint8Array.from(json, (c) => c.charCodeAt(0))
    const payload = JSON.parse(new TextDecoder().decode(bytes)) as { email?: unknown }
    return typeof payload.email === 'string' ? payload.email : null
  } catch {
    return null
  }
}

/** コードを発行してもらう */
export async function startDeviceAuthorization(
  client: GoogleClient,
  fetchImpl: Fetch = (...a) => fetch(...a),
  now = Date.now(),
): Promise<DeviceAuthorization> {
  const { status, body } = await post(fetchImpl, DEVICE_URL, { client_id: client.clientId, scope: SCOPES })
  if (status !== 200 || !str(body.device_code) || !str(body.user_code)) {
    throw new Error(`Google のコードを受け取れませんでした（${str(body.error) || status}）`)
  }
  return {
    deviceCode: str(body.device_code),
    userCode: str(body.user_code),
    verificationUrl: str(body.verification_url) || str(body.verification_uri) || 'https://www.google.com/device',
    expiresAt: now + (Number(body.expires_in) || 1800) * 1000,
    interval: Math.max(5, Number(body.interval) || 5),
  }
}

/** コードが入力されたかを確かめる */
export async function pollDeviceAuthorization(
  client: GoogleClient,
  deviceCode: string,
  fetchImpl: Fetch = (...a) => fetch(...a),
  now = Date.now(),
): Promise<PollResult> {
  const { status, body } = await post(fetchImpl, TOKEN_URL, {
    client_id: client.clientId,
    client_secret: client.clientSecret,
    device_code: deviceCode,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
  })
  if (status === 200 && str(body.access_token) && str(body.refresh_token)) {
    const scope = str(body.scope)
    if (scope && !scope.split(' ').includes(DRIVE_SCOPE)) return { status: 'no_drive' }
    return {
      status: 'ok',
      tokens: {
        accessToken: str(body.access_token),
        expiresAt: now + (Number(body.expires_in) || 3600) * 1000,
        refreshToken: str(body.refresh_token),
        email: str(body.id_token) ? emailFromIdToken(str(body.id_token)) : null,
      },
    }
  }
  switch (str(body.error)) {
    case 'authorization_pending':
      return { status: 'pending' }
    case 'slow_down':
      return { status: 'slow_down' }
    case 'access_denied':
      return { status: 'denied' }
    case 'expired_token':
      return { status: 'expired' }
    default:
      throw new Error(`Google とつなげませんでした（${str(body.error) || status}）`)
  }
}

/** 更新トークンで、新しいアクセストークンをもらう。更新トークンが無効なら AuthError */
export async function refreshAccessToken(
  client: GoogleClient,
  refreshToken: string,
  fetchImpl: Fetch = (...a) => fetch(...a),
  now = Date.now(),
): Promise<{ accessToken: string; expiresAt: number }> {
  const { status, body } = await post(fetchImpl, TOKEN_URL, {
    client_id: client.clientId,
    client_secret: client.clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  })
  if (status === 200 && str(body.access_token)) {
    return { accessToken: str(body.access_token), expiresAt: now + (Number(body.expires_in) || 3600) * 1000 }
  }
  if (str(body.error) === 'invalid_grant' || str(body.error) === 'unauthorized_client' || status === 401) {
    throw new AuthError()
  }
  throw new Error(`Google とのやりとりに失敗しました（${str(body.error) || status}）`)
}

/** つながりを解除する（Google 側でトークンを無効にする。失敗しても続ける） */
export async function revokeToken(token: string, fetchImpl: Fetch = (...a) => fetch(...a)): Promise<void> {
  try {
    await post(fetchImpl, REVOKE_URL, { token })
  } catch {
    // オフラインなどで失敗しても、端末からは消す
  }
}
