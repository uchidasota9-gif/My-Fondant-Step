/**
 * 同期データの暗号化（Web Crypto）。
 *
 * - データ鍵：AES-GCM 256bit（ランダム）。ドライブに置くファイルはすべてこの鍵で暗号化する。
 * - 合言葉から PBKDF2-SHA256（60万回、ランダムな塩）で鍵を作り、データ鍵を包んで vault に置く。
 * - 端末にはデータ鍵を取り出せない形（non-extractable）で保存する。合言葉そのものは保存しない。
 * - 追加認証データに「ファイルの種類・ID・同期のID」を入れ、ファイルの入れ替えを見破る。
 */
import * as z from 'zod/mini'

export const VAULT_FORMAT = 'fondant-step-vault'
export const VAULT_FORMAT_VERSION = 1
export const KDF_ITERATIONS = 600_000
export const PASSPHRASE_MIN_LENGTH = 8

const MAGIC = [0x46, 0x53, 0x31, 0x45] // "FS1E"
const FILE_VERSION = 1
const IV_LENGTH = 12
const HEADER_LENGTH = MAGIC.length + 1 + IV_LENGTH

export type FileKind = 'vault' | 'state' | 'photo'

export const vaultSchema = z.object({
  format: z.literal(VAULT_FORMAT),
  version: z.int(),
  vaultId: z.string().check(z.minLength(8), z.maxLength(64)),
  kdf: z.object({
    name: z.literal('PBKDF2'),
    hash: z.literal('SHA-256'),
    iterations: z.int().check(z.minimum(100_000), z.maximum(10_000_000)),
    salt: z.string().check(z.minLength(16), z.maxLength(200)),
  }),
  wrapped: z.object({ iv: z.string().check(z.minLength(8), z.maxLength(100)), key: z.string().check(z.minLength(16), z.maxLength(400)) }),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type VaultFile = z.infer<typeof vaultSchema>

/** 合言葉が違う（データ鍵を取り出せない） */
export class WrongPassphraseError extends Error {
  constructor() {
    super('合言葉が違います')
    this.name = 'WrongPassphraseError'
  }
}

/** 暗号化したファイルを開けない（壊れている・別の同期のファイル・入れ替えられた） */
export class DecryptError extends Error {
  constructor(message = '同期のファイルを読めませんでした') {
    super(message)
    this.name = 'DecryptError'
  }
}

// ───────────────────────── 合言葉 ─────────────────────────

/** 合言葉を比べられる形にする（前後の空白を除き、全角・半角の違いをそろえる） */
export function normalizePassphrase(passphrase: string): string {
  return passphrase.normalize('NFKC').trim()
}

/** 合言葉の長さを確かめる。問題があれば理由を返す */
export function checkPassphrase(passphrase: string): string | null {
  const length = [...normalizePassphrase(passphrase)].length
  if (length < PASSPHRASE_MIN_LENGTH) return `合言葉は${PASSPHRASE_MIN_LENGTH}文字以上にしてください`
  if (length > 200) return '合言葉が長すぎます'
  return null
}

// ───────────────────────── 文字列との変換 ─────────────────────────

const utf8 = new TextEncoder()

export function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const s = atob(text)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(length))
}

/** 同期のID（vault を作るたびに変わる） */
export function newVaultId(): string {
  return Array.from(randomBytes(16), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** 追加認証データ */
export function fileAad(kind: FileKind, id: string, vaultId: string): Uint8Array<ArrayBuffer> {
  return utf8.encode(`fs1|${kind}|${id}|${vaultId}`)
}

// ───────────────────────── 鍵 ─────────────────────────

async function deriveWrappingKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', utf8.encode(normalizePassphrase(passphrase)), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['wrapKey', 'unwrapKey'],
  )
}

async function wrap(dataKey: CryptoKey, passphrase: string, vaultId: string, iterations: number) {
  const salt = randomBytes(16)
  const iv = randomBytes(IV_LENGTH)
  const kek = await deriveWrappingKey(passphrase, salt, iterations)
  const wrapped = await crypto.subtle.wrapKey('raw', dataKey, kek, {
    name: 'AES-GCM',
    iv,
    additionalData: fileAad('vault', 'key', vaultId),
  })
  return {
    kdf: { name: 'PBKDF2' as const, hash: 'SHA-256' as const, iterations, salt: toBase64(salt) },
    wrapped: { iv: toBase64(iv), key: toBase64(new Uint8Array(wrapped)) },
  }
}

async function unwrap(vault: VaultFile, passphrase: string, extractable: boolean): Promise<CryptoKey> {
  const kek = await deriveWrappingKey(passphrase, fromBase64(vault.kdf.salt), vault.kdf.iterations)
  try {
    return await crypto.subtle.unwrapKey(
      'raw',
      fromBase64(vault.wrapped.key),
      kek,
      { name: 'AES-GCM', iv: fromBase64(vault.wrapped.iv), additionalData: fileAad('vault', 'key', vault.vaultId) },
      { name: 'AES-GCM', length: 256 },
      extractable,
      ['encrypt', 'decrypt'],
    )
  } catch {
    throw new WrongPassphraseError()
  }
}

/** 新しい vault（とデータ鍵）を作る */
export async function createVault(
  passphrase: string,
  now = new Date().toISOString(),
  iterations = KDF_ITERATIONS,
): Promise<{ vault: VaultFile; key: CryptoKey }> {
  const vaultId = newVaultId()
  const dataKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
  const vault: VaultFile = {
    format: VAULT_FORMAT,
    version: VAULT_FORMAT_VERSION,
    vaultId,
    ...(await wrap(dataKey, passphrase, vaultId, iterations)),
    createdAt: now,
    updatedAt: now,
  }
  // 端末に保存するのは取り出せない形の鍵
  return { vault, key: await unwrap(vault, passphrase, false) }
}

/** 合言葉で vault を開き、データ鍵（取り出せない形）を返す。合言葉が違えば WrongPassphraseError */
export async function unlockVault(vault: VaultFile, passphrase: string): Promise<CryptoKey> {
  return unwrap(vault, passphrase, false)
}

/** 合言葉を変える（データ鍵は同じまま包み直す。ほかの端末はそのまま同期を続けられる） */
export async function rewrapVault(
  vault: VaultFile,
  current: string,
  next: string,
  now = new Date().toISOString(),
): Promise<VaultFile> {
  const dataKey = await unwrap(vault, current, true)
  return { ...vault, ...(await wrap(dataKey, next, vault.vaultId, vault.kdf.iterations)), updatedAt: now }
}

export function parseVault(text: string): VaultFile {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new DecryptError('同期の設定ファイルを読めませんでした')
  }
  const parsed = vaultSchema.safeParse(json)
  if (!parsed.success) throw new DecryptError('同期の設定ファイルの形式が違います')
  return parsed.data
}

// ───────────────────────── ファイル ─────────────────────────

export async function encryptBytes(key: CryptoKey, plain: Uint8Array<ArrayBuffer>, aad: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const iv = randomBytes(IV_LENGTH)
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, plain))
  const out = new Uint8Array(HEADER_LENGTH + sealed.length)
  out.set(MAGIC, 0)
  out[MAGIC.length] = FILE_VERSION
  out.set(iv, MAGIC.length + 1)
  out.set(sealed, HEADER_LENGTH)
  return out
}

export async function decryptBytes(key: CryptoKey, data: Uint8Array<ArrayBuffer>, aad: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  if (data.length < HEADER_LENGTH + 16 || MAGIC.some((b, i) => data[i] !== b)) throw new DecryptError()
  if (data[MAGIC.length] !== FILE_VERSION) throw new DecryptError('新しい版のアプリで作られたファイルです。アプリを更新してください')
  const iv = data.slice(MAGIC.length + 1, HEADER_LENGTH)
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, data.slice(HEADER_LENGTH)))
  } catch {
    throw new DecryptError()
  }
}
