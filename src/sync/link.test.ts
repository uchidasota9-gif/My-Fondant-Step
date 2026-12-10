import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArchiveDB } from '../db/db'
import { freshDb } from '../test/fixtures'
import { NetworkError } from './drive'
import type { SyncEngine } from './engine'
import { LinkFlow } from './link'
import type { DeviceAuthorization, PollResult } from './oauth'

type Poll = PollResult | { status: 'linked'; next: 'create' | 'unlock' }

const T0 = Date.parse('2026-12-10T00:00:00.000Z')

/** 端末内 DB（fake-indexeddb）の処理は本物の setImmediate（Node.js）で進むので、それも待つ */
const immediate = (globalThis as unknown as { setImmediate: (fn: () => void) => unknown }).setImmediate
async function settle(rounds = 30) {
  for (let i = 0; i < rounds; i++) await new Promise<void>((resolve) => immediate(resolve))
}

/** 時計を進め、そのあいだに始まった処理が終わるのを待つ */
async function tick(ms: number) {
  await vi.advanceTimersByTimeAsync(ms)
  await settle()
}

function stubEngine(responses: (Poll | Error)[], startError?: Error) {
  const polls: number[] = []
  const engine = {
    startLink: vi.fn(async (): Promise<DeviceAuthorization> => {
      if (startError) throw startError
      return { deviceCode: 'dev-code', userCode: 'ABCD-EFGH', verificationUrl: 'https://www.google.com/device', expiresAt: Date.now() + 30 * 60_000, interval: 5 }
    }),
    pollLink: vi.fn(async (): Promise<Poll> => {
      polls.push(Date.now())
      const next = responses.shift() ?? { status: 'pending' }
      if (next instanceof Error) throw next
      return next
    }),
  }
  return { engine: engine as unknown as SyncEngine, polls, raw: engine }
}

describe('Google とつなぐ手順（コードの入力待ち）', () => {
  let db: ArchiveDB
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.setSystemTime(T0)
    db = freshDb()
    await db.open()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('コードを出し、決まった間隔で確かめ、入力されたらつながる（コードは途中まで端末に残し、終わったら消す）', async () => {
    const { engine, polls } = stubEngine([{ status: 'pending' }, { status: 'pending' }, { status: 'linked', next: 'create' }])
    const onLinked = vi.fn()
    const flow = new LinkFlow(engine, db, { onLinked })
    const seen: string[] = []
    flow.subscribe(() => seen.push(flow.getState().step))
    await flow.start()
    expect(flow.getState()).toMatchObject({ step: 'code', authz: { userCode: 'ABCD-EFGH' } })
    expect((await db.syncState.get('linking'))?.value).toMatchObject({ deviceCode: 'dev-code' })
    await tick(4_900)
    expect(polls).toHaveLength(0)
    await tick(15_200)
    expect(polls.map((t) => t - T0)).toEqual([5_000, 10_000, 15_000])
    expect(flow.getState().step).toBe('linked')
    expect(onLinked).toHaveBeenCalledTimes(1)
    expect(await db.syncState.get('linking')).toBeUndefined()
    expect(seen).toEqual(['starting', 'code', 'linked'])
  })

  it('「間隔をあけて」と言われたら5秒のばす', async () => {
    const { engine, polls } = stubEngine([{ status: 'slow_down' }, { status: 'pending' }, { status: 'linked', next: 'unlock' }])
    const flow = new LinkFlow(engine, db)
    await flow.start()
    await tick(40_000)
    expect(polls.map((t) => t - T0)).toEqual([5_000, 15_000, 25_000])
    expect(flow.getState().step).toBe('linked')
  })

  it('許可されなかった・期限切れ・ドライブの許可なしは、理由を出して終わる', async () => {
    for (const status of ['denied', 'expired', 'no_drive'] as const) {
      const { engine } = stubEngine([{ status }])
      const flow = new LinkFlow(engine, db)
      await flow.start()
      await tick(5_000)
      const state = flow.getState()
      expect(state).toMatchObject({ step: 'failed', reason: status })
      if (state.step === 'failed') expect(state.message.length).toBeGreaterThan(10)
      expect(await db.syncState.get('linking')).toBeUndefined()
    }
  })

  it('オフラインの間は待ち続け、つながったら続ける', async () => {
    const { engine } = stubEngine([new NetworkError(), new NetworkError(), { status: 'pending' }, { status: 'linked', next: 'create' }])
    const flow = new LinkFlow(engine, db)
    await flow.start()
    await tick(5_000)
    expect(flow.getState()).toMatchObject({ step: 'code', offline: true })
    await tick(10_000)
    expect(flow.getState()).toMatchObject({ step: 'code', offline: false })
    await tick(5_000)
    expect(flow.getState().step).toBe('linked')
  })

  it('思いがけない誤りは、その内容を出して終わる', async () => {
    const { engine } = stubEngine([new Error('Google とつなげませんでした（invalid_client）')])
    const flow = new LinkFlow(engine, db)
    await flow.start()
    await tick(5_000)
    expect(flow.getState()).toMatchObject({ step: 'failed', reason: 'error', message: 'Google とつなげませんでした（invalid_client）' })
  })

  it('コードを発行してもらえなければ、理由を出す', async () => {
    const offline = new LinkFlow(stubEngine([], new NetworkError()).engine, db)
    await offline.start()
    expect(offline.getState()).toMatchObject({ step: 'failed', reason: 'error' })
    const state = offline.getState()
    if (state.step === 'failed') expect(state.message).toContain('インターネット')
  })

  it('期限が過ぎたら、確かめずに期限切れにする', async () => {
    const { engine, polls } = stubEngine([])
    const flow = new LinkFlow(engine, db)
    await flow.start()
    await tick(31 * 60_000)
    expect(flow.getState()).toMatchObject({ step: 'failed', reason: 'expired' })
    // 期限（30分）までは確かめ続ける
    expect(polls.length).toBeGreaterThan(300)
    const count = polls.length
    await tick(60_000)
    expect(polls.length).toBe(count)
  })

  it('アプリを開き直しても、続きから確かめる。期限の切れたコードは捨てる', async () => {
    const first = stubEngine([])
    const flow = new LinkFlow(first.engine, db)
    await flow.start()
    // 開き直し（新しい LinkFlow）
    const second = stubEngine([{ status: 'linked', next: 'unlock' }])
    const onLinked = vi.fn()
    const again = new LinkFlow(second.engine, db, { onLinked })
    await again.resume()
    expect(again.getState()).toMatchObject({ step: 'code', authz: { deviceCode: 'dev-code' } })
    await tick(0)
    expect(second.polls).toHaveLength(1)
    expect(again.getState().step).toBe('linked')
    expect(onLinked).toHaveBeenCalled()
    await flow.cancel()

    // 期限切れのコード
    await db.syncState.put({
      key: 'linking',
      value: { deviceCode: 'old', userCode: 'OLD', verificationUrl: 'https://www.google.com/device', expiresAt: Date.now() - 1, interval: 5 },
    })
    const third = stubEngine([])
    const stale = new LinkFlow(third.engine, db)
    await stale.resume()
    expect(stale.getState().step).toBe('idle')
    expect(await db.syncState.get('linking')).toBeUndefined()
  })

  it('やめたら確かめるのをやめ、確かめている途中の結果も捨てる', async () => {
    let release: (v: Poll) => void = () => {}
    const { engine, raw } = stubEngine([])
    raw.pollLink.mockImplementationOnce(() => new Promise<Poll>((resolve) => (release = resolve)))
    const onLinked = vi.fn()
    const flow = new LinkFlow(engine, db, { onLinked })
    await flow.start()
    await tick(5_000)
    expect(raw.pollLink).toHaveBeenCalledTimes(1)
    await flow.cancel()
    release({ status: 'linked', next: 'create' })
    await tick(60_000)
    expect(flow.getState().step).toBe('idle')
    expect(onLinked).not.toHaveBeenCalled()
    expect(raw.pollLink).toHaveBeenCalledTimes(1)
    expect(await db.syncState.get('linking')).toBeUndefined()
  })

  it('アプリに戻ったら、待たずに確かめる', async () => {
    const { engine, polls } = stubEngine([{ status: 'pending' }, { status: 'linked', next: 'create' }])
    const flow = new LinkFlow(engine, db)
    await flow.start()
    await tick(1_000)
    flow.checkNow()
    await tick(0)
    expect(polls.map((t) => t - T0)).toEqual([1_000])
    await tick(5_000)
    expect(flow.getState().step).toBe('linked')
  })
})
