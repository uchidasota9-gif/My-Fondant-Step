import { describe, expect, it } from 'vitest'
import type { MemoryAgg } from '../db/aggregates'
import { fakeImage } from '../test/fixtures'
import {
  checkPassphrase,
  createVault,
  decryptBytes,
  DecryptError,
  encryptBytes,
  fileAad,
  parseVault,
  rewrapVault,
  unlockVault,
  WrongPassphraseError,
} from './crypto'
import { AuthError, DriveError, googleDrive, NetworkError } from './drive'
import {
  decodePhoto,
  decodeState,
  deviceLabel,
  encodePhoto,
  encodeState,
  openPhoto,
  openState,
  parseItem,
  sealPhoto,
  sealState,
  STATE_FORMAT,
  type StateFile,
} from './format'
import { emailFromIdToken, pollDeviceAuthorization, refreshAccessToken, startDeviceAuthorization } from './oauth'
import { encodeStamp } from './stamp'

const ITER = 100_000
const t = '2026-12-10T00:00:00.000Z'
const DEV = 'abcdefghijkl'
const stamp = encodeStamp({ t: 1_000, c: 0 }, DEV)

function memoryAgg(id = 'm1'): MemoryAgg {
  return {
    kind: 'm',
    memory: {
      id,
      title: '入学式',
      body: '',
      date: { start: { p: 'day', y: 2024, m: 4, d: 12 } },
      grade: null,
      age: '',
      affiliations: [],
      place: '',
      placement: { posKey: null, tieOrder: 1, locked: false },
      coverPhotoId: null,
      createdAt: t,
      updatedAt: t,
    },
    songs: [{ id: 'l1', memoryId: id, musicId: 's1', order: 0, createdAt: t }],
    groups: [],
    photos: [],
  }
}

describe('暗号化', () => {
  it('合言葉は8文字以上（全角・半角の違いと前後の空白はそろえる）', () => {
    expect(checkPassphrase('1234567')).toMatch('8文字以上')
    expect(checkPassphrase('  1234567  ')).toMatch('8文字以上')
    expect(checkPassphrase('ひらがなでも八文字')).toBeNull()
  })

  it('合言葉が合えばデータ鍵を取り出せ、違えば取り出せない。合言葉を変えても同じデータ鍵', async () => {
    const { vault, key } = await createVault('はじめの合言葉です', t, ITER)
    expect(key.extractable).toBe(false)
    const sealed = await encryptBytes(key, new TextEncoder().encode('ひみつ'), fileAad('state', DEV, vault.vaultId))
    await expect(unlockVault(vault, 'ちがう合言葉ですね')).rejects.toBeInstanceOf(WrongPassphraseError)
    const again = await unlockVault(parseVault(JSON.stringify(vault)), 'はじめの合言葉です')
    expect(new TextDecoder().decode(await decryptBytes(again, sealed, fileAad('state', DEV, vault.vaultId)))).toBe('ひみつ')

    const changed = await rewrapVault(vault, 'はじめの合言葉です', 'つぎの合言葉ですよ', t)
    expect(changed.vaultId).toBe(vault.vaultId)
    await expect(unlockVault(changed, 'はじめの合言葉です')).rejects.toBeInstanceOf(WrongPassphraseError)
    const next = await unlockVault(changed, 'つぎの合言葉ですよ')
    expect(new TextDecoder().decode(await decryptBytes(next, sealed, fileAad('state', DEV, vault.vaultId)))).toBe('ひみつ')
    await expect(rewrapVault(vault, 'ちがう合言葉ですね', 'x'.repeat(8), t)).rejects.toBeInstanceOf(WrongPassphraseError)
  })

  it('全角の英数字で入れても、半角と同じ合言葉とみなす', async () => {
    const { vault } = await createVault('Sakura2024', t, ITER)
    await expect(unlockVault(vault, 'Ｓａｋｕｒａ２０２４')).resolves.toBeDefined()
  })

  it('別のファイル用に暗号化したものや、書き換えられたものは開けない', async () => {
    const { vault, key } = await createVault('はじめの合言葉です', t, ITER)
    const aad = fileAad('photo', 'p1', vault.vaultId)
    const sealed = await encryptBytes(key, new Uint8Array([1, 2, 3, 4]), aad)
    await expect(decryptBytes(key, sealed, fileAad('photo', 'p2', vault.vaultId))).rejects.toBeInstanceOf(DecryptError)
    const tampered = sealed.slice()
    tampered[tampered.length - 1] ^= 1
    await expect(decryptBytes(key, tampered, aad)).rejects.toBeInstanceOf(DecryptError)
    await expect(decryptBytes(key, new Uint8Array([1, 2, 3]), aad)).rejects.toBeInstanceOf(DecryptError)
  })

  it('形式の違う vault は読まない', () => {
    expect(() => parseVault('{')).toThrow()
    expect(() => parseVault(JSON.stringify({ format: 'other' }))).toThrow()
  })
})

describe('同期ファイルの形式', () => {
  it('同期ファイルを暗号化して開くと、同じ内容に戻る', async () => {
    const { vault, key } = await createVault('はじめの合言葉です', t, ITER)
    const file: StateFile = {
      format: STATE_FORMAT,
      version: 1,
      deviceId: DEV,
      device: { label: 'iPhone' },
      appVersion: '0.7.0',
      savedAt: t,
      items: [
        { k: 'm:m1', v: stamp, b: null, data: memoryAgg() },
        { k: 's:s9', v: stamp, b: stamp, d: 1, i: 's:s1' },
      ],
    }
    const sealed = await sealState(key, vault.vaultId, file)
    const { file: back, skipped } = await openState(key, vault.vaultId, DEV, sealed)
    expect(skipped).toBe(0)
    expect(back.items).toEqual(file.items)
    // ファイル名の端末と違う端末のファイルとしては開けない
    await expect(openState(key, vault.vaultId, 'zzzzzzzzzzzz', sealed)).rejects.toThrow()
  })

  it('おかしな項目は、その項目だけ外す', () => {
    const good = { k: 'm:m1', v: stamp, b: null, data: memoryAgg() }
    const bytes = encodeState({
      format: STATE_FORMAT,
      version: 1,
      deviceId: DEV,
      device: { label: 'x' },
      appVersion: '1',
      savedAt: t,
      items: [
        good,
        { k: 'm:m2', v: stamp, b: null, data: memoryAgg() } as never, // キーと内容が違う
        { k: 'x:1', v: stamp, b: null, d: 1 } as never, // 種類が違う
        { k: 'm:m3', v: 'bad', b: null, d: 1 } as never, // 版の形式が違う
        { k: 'm:m4', v: stamp, b: null, d: 1, i: 's:s1' } as never, // まとめた先は曲だけ
        { k: 'm:m1', v: stamp, b: null, data: memoryAgg() }, // 同じキーが2回
      ],
    })
    const { file, skipped } = decodeState(bytes)
    expect(file.items.map((i) => i.k)).toEqual(['m:m1'])
    expect(skipped).toBe(5)
    expect(parseItem({ k: 'm:m1', v: stamp, b: null })).toBeNull() // 内容も削除の印もない
  })

  it('新しい形式の同期ファイルは「新しい版のアプリ」として知らせる', () => {
    const bytes = encodeState({ format: STATE_FORMAT, version: 2, deviceId: DEV, device: { label: 'x' }, appVersion: '1', savedAt: t, items: [] })
    expect(() => decodeState(bytes)).toThrow(expect.objectContaining({ newer: true }))
  })

  it('写真のデータを暗号化して開くと、同じデータに戻る', async () => {
    const { vault, key } = await createVault('はじめの合言葉です', t, ITER)
    const image = fakeImage(5)
    const data = { id: 'p1', full: image.full, thumb: image.thumb }
    expect(decodePhoto('p1', encodePhoto(data))).toEqual(data)
    const sealed = await sealPhoto(key, vault.vaultId, data)
    expect(await openPhoto(key, vault.vaultId, 'p1', sealed)).toEqual(data)
    await expect(openPhoto(key, vault.vaultId, 'p2', sealed)).rejects.toBeInstanceOf(DecryptError)
  })

  it('端末の種類の名前', () => {
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('iPhone')
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131')).toBe('Windows のパソコン')
  })
})

/** 決まった応答を返す fetch（送った内容を記録する） */
function scriptedFetch(responses: (Response | Error)[]) {
  const sent: { url: string; init?: RequestInit }[] = []
  const fn: typeof fetch = async (input, init) => {
    sent.push({ url: String(input), init })
    const next = responses.shift()
    if (!next) throw new Error('予定にない通信')
    if (next instanceof Error) throw next
    return next
  }
  return { fn, sent }
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('Google へのログイン（デバイスフロー）', () => {
  const client = { clientId: 'id.apps.googleusercontent.com', clientSecret: 'secret' }

  it('コードを発行し、入力されるまで待ち、トークンとメールアドレスを受け取る', async () => {
    const payload = btoa(JSON.stringify({ email: 'me@example.com' })).replace(/=+$/, '')
    const { fn, sent } = scriptedFetch([
      json(200, { device_code: 'dc', user_code: 'ABCD-EFGH', verification_url: 'https://www.google.com/device', expires_in: 1800, interval: 5 }),
      json(428, { error: 'authorization_pending' }),
      json(403, { error: 'slow_down' }),
      json(200, {
        access_token: 'at',
        expires_in: 3599,
        refresh_token: 'rt',
        scope: 'https://www.googleapis.com/auth/drive.appdata openid https://www.googleapis.com/auth/userinfo.email',
        id_token: `x.${payload}.y`,
      }),
    ])
    const authz = await startDeviceAuthorization(client, fn, 0)
    expect(authz).toMatchObject({ userCode: 'ABCD-EFGH', verificationUrl: 'https://www.google.com/device', expiresAt: 1_800_000, interval: 5 })
    expect(sent[0].init?.body).toContain('scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive.appdata+openid+email')
    expect(await pollDeviceAuthorization(client, 'dc', fn, 0)).toEqual({ status: 'pending' })
    expect(await pollDeviceAuthorization(client, 'dc', fn, 0)).toEqual({ status: 'slow_down' })
    expect(await pollDeviceAuthorization(client, 'dc', fn, 0)).toEqual({
      status: 'ok',
      tokens: { accessToken: 'at', expiresAt: 3_599_000, refreshToken: 'rt', email: 'me@example.com' },
    })
    expect(sent[1].init?.body).toContain('client_secret=secret')
  })

  it('拒否・期限切れ・ドライブを許可しなかったときを見分ける', async () => {
    const { fn } = scriptedFetch([
      json(403, { error: 'access_denied' }),
      json(400, { error: 'expired_token' }),
      json(200, { access_token: 'at', refresh_token: 'rt', scope: 'openid email' }),
    ])
    expect(await pollDeviceAuthorization(client, 'dc', fn)).toEqual({ status: 'denied' })
    expect(await pollDeviceAuthorization(client, 'dc', fn)).toEqual({ status: 'expired' })
    expect(await pollDeviceAuthorization(client, 'dc', fn)).toEqual({ status: 'no_drive' })
  })

  it('更新トークンが無効になったら、つなぎ直しが必要と知らせる', async () => {
    const { fn } = scriptedFetch([json(200, { access_token: 'new', expires_in: 3600 }), json(400, { error: 'invalid_grant' }), new TypeError('offline')])
    expect(await refreshAccessToken(client, 'rt', fn, 0)).toEqual({ accessToken: 'new', expiresAt: 3_600_000 })
    await expect(refreshAccessToken(client, 'rt', fn)).rejects.toBeInstanceOf(AuthError)
    await expect(refreshAccessToken(client, 'rt', fn)).rejects.toBeInstanceOf(NetworkError)
  })

  it('ID トークンからメールアドレスを読む（読めなければ null）', () => {
    const payload = btoa(unescape(encodeURIComponent(JSON.stringify({ email: 'さくら@example.com' }))))
    expect(emailFromIdToken(`a.${payload}.b`)).toBe('さくら@example.com')
    expect(emailFromIdToken('broken')).toBeNull()
  })
})

describe('Google ドライブとのやりとり', () => {
  it('一覧はページをたどり、アプリ専用の場所を appProperties で探す', async () => {
    const { fn, sent } = scriptedFetch([
      json(200, { files: [{ id: '1', name: 'a', size: '10', version: '3', appProperties: { kind: 'state' } }], nextPageToken: 'next' }),
      json(200, { files: [{ id: '2', name: 'b' }] }),
    ])
    const drive = googleDrive(async () => 'token', fn)
    const files = await drive.list({ ns: 'fs1', kind: 'state' })
    expect(files.map((f) => f.id)).toEqual(['1', '2'])
    expect(files[0]).toMatchObject({ size: 10, version: '3' })
    const url = new URL(sent[0].url)
    expect(url.searchParams.get('spaces')).toBe('appDataFolder')
    expect(url.searchParams.get('q')).toBe(
      "appProperties has { key='ns' and value='fs1' } and appProperties has { key='kind' and value='state' } and trashed = false",
    )
    expect(new URL(sent[1].url).searchParams.get('pageToken')).toBe('next')
    expect((sent[0].init!.headers as Record<string, string>).Authorization).toBe('Bearer token')
  })

  it('アクセストークンの期限が切れていたら、取り直して1回だけやり直す', async () => {
    const tokens: boolean[] = []
    const { fn } = scriptedFetch([json(401, {}), json(200, { files: [] }), json(401, {}), json(401, {})])
    const drive = googleDrive(async (refresh) => {
      tokens.push(!!refresh)
      return refresh ? 'fresh' : 'old'
    }, fn)
    await drive.list({})
    expect(tokens).toEqual([false, true])
    await expect(drive.list({})).rejects.toBeInstanceOf(AuthError)
  })

  it('容量不足・見つからない・通信できないを見分け、削除はなくても成功とする', async () => {
    const { fn } = scriptedFetch([
      json(403, { error: { message: 'full', errors: [{ reason: 'storageQuotaExceeded' }] } }),
      json(404, { error: { errors: [{ reason: 'notFound' }] } }),
      new TypeError('offline'),
      json(404, {}),
    ])
    const drive = googleDrive(async () => 'token', fn)
    const body = new Uint8Array([1, 2, 3])
    await expect(drive.create('x', {}, body)).rejects.toSatisfy((e) => e instanceof DriveError && e.quotaExceeded)
    await expect(drive.download('x')).rejects.toSatisfy((e) => e instanceof DriveError && e.notFound)
    await expect(drive.download('x')).rejects.toBeInstanceOf(NetworkError)
    await expect(drive.remove('x')).resolves.toBeUndefined()
  })

  it('ファイルを作るときは、名前・場所・appProperties と中身を1回で送る', async () => {
    const { fn, sent } = scriptedFetch([json(200, { id: 'new', name: 'fs1-state-x.bin', version: '1' })])
    const drive = googleDrive(async () => 'token', fn)
    const file = await drive.create('fs1-state-x.bin', { ns: 'fs1', kind: 'state' }, new Uint8Array([9, 8, 7]))
    expect(file.id).toBe('new')
    expect(sent[0].url).toContain('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart')
    const text = await (sent[0].init!.body as Blob).text()
    expect(text).toContain('"parents":["appDataFolder"]')
    expect(text).toContain('"appProperties":{"ns":"fs1","kind":"state"}')
  })
})
