import { describe, expect, it } from 'vitest'
import { buildAggregates, hashAggregate } from '../db/aggregates'
import type { ArchiveDB } from '../db/db'
import { addPhoto, deleteMemory, loadSnapshot, saveMemory } from '../db/repo'
import { deleteTrashEntries } from '../db/trash'
import { fakeImage, freshDb, memoryInput, seedArchive } from '../test/fixtures'
import { API_DISABLED_MESSAGE, AuthError, DriveError, memoryDrive, NetworkError } from './drive'
import { SyncEngine } from './engine'
import { sealState, STATE_FORMAT } from './format'

const okFetch: typeof fetch = async () => new Response('{}', { status: 200 })

function makeWorld() {
  let t = Date.parse('2026-12-10T00:00:00.000Z')
  const now = () => t
  const advance = (ms: number) => {
    t += ms
  }
  const drive = memoryDrive(now)
  async function device(name: string) {
    const db = freshDb()
    await db.open()
    const engine = new SyncEngine(
      db,
      { ns: 'fs1test', client: null, appVersion: 'test' },
      { drive, now, fetch: okFetch, kdfIterations: 100_000 },
    )
    return { name, db, engine }
  }
  const tokens = (email: string) => ({ accessToken: 'token', expiresAt: t + 3_600_000, refreshToken: 'refresh', email })
  return { drive, device, advance, tokens, now }
}

type Dev = Awaited<ReturnType<ReturnType<typeof makeWorld>['device']>>

async function contents(db: ArchiveDB) {
  const aggs = buildAggregates(await loadSnapshot(db))
  return new Map([...aggs].map(([k, a]) => [k, hashAggregate(a)]))
}

async function expectSame(a: Dev, b: Dev) {
  expect(await contents(b.db)).toEqual(await contents(a.db))
}

const PASS = 'さくら色の自転車'
const NEW_PASS = 'あたらしい合言葉です'

async function setUpTwo(w: ReturnType<typeof makeWorld>) {
  const a = await w.device('A')
  const b = await w.device('B')
  expect(await a.engine.linkWithTokens(w.tokens('me@example.com'))).toBe('create')
  expect(await a.engine.createWithPassphrase(PASS)).toBe('ok')
  expect(await b.engine.linkWithTokens(w.tokens('me@example.com'))).toBe('unlock')
  expect(await b.engine.unlockWithPassphrase(PASS)).toBe('ok')
  return { a, b }
}

describe('同期の実行（ドライブを模擬）', () => {
  it('1台目で合言葉を決め、2台目は同じ合言葉で加わると、記録と写真が届く。ドライブのファイルからは内容を読めない', async () => {
    const w = makeWorld()
    const a = await w.device('A')
    const b = await w.device('B')
    expect(await a.engine.linkWithTokens(w.tokens('me@example.com'))).toBe('create')
    await expect(a.engine.createWithPassphrase('短い')).rejects.toThrow('8文字以上')
    expect(await a.engine.createWithPassphrase(PASS)).toBe('ok')
    await seedArchive(a.db)
    const first = await a.engine.cycle()
    expect(first).toMatchObject({ ok: true, pushed: true })

    expect(await b.engine.linkWithTokens(w.tokens('me@example.com'))).toBe('unlock')
    expect(await b.engine.unlockWithPassphrase('ちがう合言葉ですよ')).toBe('wrong')
    // 全角・半角や前後の空白の違いは同じとみなす
    expect(await b.engine.unlockWithPassphrase(`  ${PASS} `)).toBe('ok')
    const second = await b.engine.cycle()
    expect(second.ok).toBe(true)
    expect(second.pulled?.applied).toBeGreaterThan(0)
    await expectSame(a, b)
    for (const p of await b.db.photos.toArray()) expect(await b.db.photoData.get(p.id)).toBeDefined()
    expect(b.engine.getStatus()).toMatchObject({ phase: 'idle', email: 'me@example.com' })

    // ドライブのファイル：中身は暗号化されている
    const decoder = new TextDecoder()
    for (const { meta, body } of w.drive.files.values()) {
      const text = decoder.decode(body)
      expect(text.includes('入学式'), meta.name).toBe(false)
      expect(text.includes('桜がきれいだった'), meta.name).toBe(false)
    }
    const names = [...w.drive.files.values()].map((f) => f.meta.name)
    expect(names.filter((n) => n.startsWith('fs1test-photo-'))).toHaveLength(2)
    expect(names.filter((n) => n.startsWith('fs1test-state-'))).toHaveLength(2)
    expect(names).toContain('fs1test-vault.json')
  })

  it('変更が双方向に届き、変更がなければ送らない', async () => {
    const w = makeWorld()
    const { a, b } = await setUpTwo(w)
    const { m1 } = await seedArchive(a.db)
    await a.engine.cycle()
    await b.engine.cycle()
    await b.db.memories.update(m1, { title: 'B で直した', updatedAt: new Date(w.now()).toISOString() })
    w.advance(1000)
    expect((await b.engine.cycle()).pushed).toBe(true)
    expect((await b.engine.cycle()).pushed).toBe(false)
    await a.engine.cycle()
    expect((await a.db.memories.get(m1))!.title).toBe('B で直した')
    await expectSame(a, b)
  })

  it('合言葉を変えても、ほかの端末は同期を続けられ、新しく加える端末は新しい合言葉を使う', async () => {
    const w = makeWorld()
    const { a, b } = await setUpTwo(w)
    await seedArchive(a.db)
    await a.engine.cycle()
    expect(await a.engine.changePassphrase('ちがう合言葉ですよ', NEW_PASS)).toBe('wrong')
    expect(await a.engine.changePassphrase(PASS, NEW_PASS)).toBe('ok')
    const r = await b.engine.cycle()
    expect(r.ok).toBe(true)
    await expectSame(a, b)
    const c = await w.device('C')
    expect(await c.engine.linkWithTokens(w.tokens('me@example.com'))).toBe('unlock')
    expect(await c.engine.unlockWithPassphrase(PASS)).toBe('wrong')
    expect(await c.engine.unlockWithPassphrase(NEW_PASS)).toBe('ok')
    await c.engine.cycle()
    await expectSame(a, c)
  })

  it('同期をやり直すと、ほかの端末は新しい合言葉を入れるまで止まり、入れると手元の記録を合わせて再開する', async () => {
    const w = makeWorld()
    const { a, b } = await setUpTwo(w)
    await seedArchive(a.db)
    await a.engine.cycle()
    await b.engine.cycle()
    await saveMemory(b.db, memoryInput({ title: 'B だけの思い出' }))
    await a.engine.resetWithPassphrase(NEW_PASS)
    await a.engine.cycle()
    const stopped = await b.engine.cycle()
    expect(stopped.ok).toBe(false)
    expect(b.engine.getStatus().phase).toBe('vault-changed')
    expect(await b.engine.cycle()).toEqual({ ok: false }) // 合言葉を入れるまで同期しない
    expect(await b.engine.unlockWithPassphrase(PASS)).toBe('wrong')
    expect(await b.engine.unlockWithPassphrase(NEW_PASS)).toBe('ok')
    await b.engine.cycle()
    await a.engine.cycle()
    await expectSame(a, b)
    expect((await a.db.memories.toArray()).map((m) => m.title)).toContain('B だけの思い出')
  })

  it('同期をやめると、その端末のファイルはドライブから消え、記録は端末に残る', async () => {
    const w = makeWorld()
    const { a, b } = await setUpTwo(w)
    await seedArchive(a.db)
    await a.engine.cycle()
    await b.engine.cycle()
    const before = await b.db.memories.count()
    await b.engine.disconnect()
    expect(b.engine.getStatus().phase).toBe('off')
    expect(await b.db.memories.count()).toBe(before)
    const states = [...w.drive.files.values()].filter((f) => f.meta.appProperties.kind === 'state')
    expect(states).toHaveLength(1)
    expect(await b.engine.cycle()).toEqual({ ok: false })
  })

  it('ドライブの同期データがなくなっていたら、作り直しを案内する', async () => {
    const w = makeWorld()
    const { a } = await setUpTwo(w)
    await a.engine.cycle()
    w.drive.files.clear()
    expect((await a.engine.cycle()).ok).toBe(false)
    expect(a.engine.getStatus().phase).toBe('needs-new-passphrase')
    await a.engine.resetWithPassphrase(NEW_PASS)
    expect((await a.engine.cycle()).ok).toBe(true)
  })

  it('同時に2台で合言葉を決めても、同期は1つになる', async () => {
    const w = makeWorld()
    const a = await w.device('A')
    const b = await w.device('B')
    await a.engine.linkWithTokens(w.tokens('me@example.com'))
    await b.engine.linkWithTokens(w.tokens('me@example.com'))
    const results = await Promise.all([a.engine.createWithPassphrase(PASS), b.engine.createWithPassphrase(NEW_PASS)])
    expect(results.sort()).toEqual(['exists', 'ok'])
    expect([...w.drive.files.values()].filter((f) => f.meta.appProperties.kind === 'vault')).toHaveLength(1)
  })

  it('オフラインのときは「オフライン」になり、つながると続きから同期する', async () => {
    const w = makeWorld()
    const { a, b } = await setUpTwo(w)
    await seedArchive(a.db)
    await a.engine.cycle()
    w.drive.failNext('download', new NetworkError())
    expect((await b.engine.cycle()).ok).toBe(false)
    expect(b.engine.getStatus().phase).toBe('offline')
    expect((await b.engine.cycle()).ok).toBe(true)
    await expectSame(a, b)
  })

  it('Google とのつながりが切れたら、つなぎ直すよう案内する。つなぎ直せば合言葉なしで再開する', async () => {
    const w = makeWorld()
    const { a } = await setUpTwo(w)
    w.drive.failNext('list', new AuthError())
    expect((await a.engine.cycle()).ok).toBe(false)
    expect(a.engine.getStatus().phase).toBe('relink')
    expect(await a.engine.cycle()).toEqual({ ok: false })
    expect(await a.engine.linkWithTokens(w.tokens('me@example.com'))).toBe('unlock')
    expect(a.engine.getStatus().phase).toBe('idle')
    expect((await a.engine.cycle()).ok).toBe(true)
  })

  it('写真がドライブになかった記録も取り込み、写真が届いたらあとで取り直す', async () => {
    const w = makeWorld()
    const { a, b } = await setUpTwo(w)
    const { m1 } = await seedArchive(a.db)
    await a.engine.cycle()
    const photoFiles = [...w.drive.files.entries()].filter(([, f]) => f.meta.appProperties.kind === 'photo')
    for (const [id] of photoFiles) w.drive.files.delete(id)
    await b.engine.cycle()
    expect(await b.db.memories.get(m1)).toBeDefined()
    const photos = await b.db.photos.where('ownerId').equals(m1).toArray()
    expect(photos).toHaveLength(2)
    expect(await b.db.photoData.get(photos[0].id)).toBeUndefined()
    // A をもう一度起動すると、ドライブにない写真を送り直す
    const a2 = new SyncEngine(a.db, { ns: 'fs1test', client: null, appVersion: 'test' }, { drive: w.drive, now: w.now, fetch: okFetch })
    await a2.cycle()
    w.advance(31 * 60_000)
    await b.engine.cycle()
    for (const p of photos) expect(await b.db.photoData.get(p.id)).toBeDefined()
  })

  it('どの端末からも使われなくなった写真は、7日たってからドライブから消す', async () => {
    const w = makeWorld()
    const { a } = await setUpTwo(w)
    const draftId = 'd1'
    const photo = await addPhoto(a.db, 'draft', draftId, fakeImage(3))
    const { id } = await saveMemory(a.db, memoryInput({ photoIds: [photo.id] }), { draftId })
    await a.engine.cycle()
    const photoCount = () => [...w.drive.files.values()].filter((f) => f.meta.appProperties.kind === 'photo').length
    expect(photoCount()).toBe(1)
    await deleteMemory(a.db, id)
    await deleteTrashEntries(a.db)
    w.advance(2 * 86_400_000)
    await a.engine.cycle()
    expect(photoCount()).toBe(1) // まだ7日たっていない
    w.advance(6 * 86_400_000)
    await a.engine.cycle()
    expect(photoCount()).toBe(0)
  })

  it('ほかの端末で新しい版のアプリが使われていたら、更新を促す（その端末の変更は取り込まない）', async () => {
    const w = makeWorld()
    const { a, b } = await setUpTwo(w)
    await a.engine.cycle()
    const vault = (await b.db.syncState.get('vault'))!.value as { vaultId: string; key: CryptoKey }
    const deviceId = 'zzzzzzzzzzzz'
    const sealed = await sealState(vault.key, vault.vaultId, {
      format: STATE_FORMAT,
      version: 99,
      deviceId,
      device: { label: '未来の端末' },
      appVersion: '9.9.9',
      savedAt: new Date(w.now()).toISOString(),
      items: [],
    })
    await w.drive.create('fs1test-state-zzzzzzzzzzzz.bin', { ns: 'fs1test', kind: 'state', device: deviceId, vault: vault.vaultId }, sealed)
    const r = await b.engine.cycle()
    expect(r.ok).toBe(true)
    expect(b.engine.getStatus().phase).toBe('update-required')
    // 変わっていなければ読み直さないが、案内は続ける
    const downloads = w.drive.calls.download
    await b.engine.cycle()
    expect(w.drive.calls.download).toBe(downloads)
    expect(b.engine.getStatus().phase).toBe('update-required')
  })

  it('起動したときに、前回の状態から同期の段階を戻す', async () => {
    const w = makeWorld()
    const { a } = await setUpTwo(w)
    await a.engine.cycle()
    const again = new SyncEngine(a.db, { ns: 'fs1test', client: null, appVersion: 'test' }, { drive: w.drive, now: w.now, fetch: okFetch })
    const status = await again.restoreStatus()
    expect(status.phase).toBe('idle')
    expect(status.lastSyncAt).not.toBeNull()
    expect(await again.isEnabled()).toBe(true)
  })

  it('つないだ直後にドライブを確かめられなくても、つながりは保ち、合言葉を入れるときに改めて確かめる', async () => {
    const w = makeWorld()
    const a = await w.device('A')
    w.drive.failNext('list', new NetworkError())
    expect(await a.engine.linkWithTokens(w.tokens('me@example.com'))).toBe('unlock')
    expect(a.engine.getStatus()).toMatchObject({ phase: 'needs-passphrase', email: 'me@example.com' })
    expect(await a.engine.isLinked()).toBe(true)
    // ドライブにはまだ同期のデータがない → 合言葉を決める段階へ
    expect(await a.engine.unlockWithPassphrase(PASS)).toBe('missing')
    expect(a.engine.getStatus().phase).toBe('needs-new-passphrase')
    expect(await a.engine.createWithPassphrase(PASS)).toBe('ok')
    expect(await a.engine.isEnabled()).toBe(true)
  })

  it('同期は写真の受け取りの途中でもやめられ、やめている間は始めない。再開すると続きから取り込む', async () => {
    const w = makeWorld()
    const { a, b } = await setUpTwo(w)
    await seedArchive(a.db)
    expect((await a.engine.cycle()).ok).toBe(true)

    const download = w.drive.download.bind(w.drive)
    let count = 0
    w.drive.download = async (id) => {
      count++
      if (count === 2) b.engine.holdCycles()
      return download(id)
    }
    expect((await b.engine.cycle()).ok).toBe(false)
    expect(count).toBe(2)
    expect(b.engine.getStatus()).toMatchObject({ phase: 'idle', progress: null })
    const lists = w.drive.calls.list
    expect((await b.engine.cycle()).ok).toBe(false)
    expect(w.drive.calls.list).toBe(lists)

    b.engine.allowCycles()
    w.drive.download = download
    expect((await b.engine.cycle()).ok).toBe(true)
    await expectSame(a, b)
    for (const p of await b.db.photos.toArray()) expect(await b.db.photoData.get(p.id)).toBeDefined()
  })

  it('Google Cloud で Google Drive API が有効になっていなければ、そのことを伝える', async () => {
    const w = makeWorld()
    const { a } = await setUpTwo(w)
    w.drive.failNext(
      'list',
      new DriveError(403, 'accessNotConfigured', 'ドライブの処理に失敗しました（403）：Google Drive API has not been used in project 1 before or it is disabled.'),
    )
    expect((await a.engine.cycle()).ok).toBe(false)
    expect(a.engine.getStatus()).toMatchObject({ phase: 'error', message: API_DISABLED_MESSAGE })
  })
})
