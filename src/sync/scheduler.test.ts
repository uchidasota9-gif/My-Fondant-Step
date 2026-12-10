import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ArchiveDB } from '../db/db'
import type { SyncEngine } from './engine'
import { SyncScheduler } from './scheduler'

/** Web Locks の簡単な模擬（同じ名前は1つずつ。ifAvailable なら待たない） */
function fakeLocks() {
  const held = new Set<string>()
  const queue = new Map<string, (() => void)[]>()
  const release = (name: string) => {
    held.delete(name)
    queue.get(name)?.shift()?.()
  }
  return {
    async request(name: string, ...args: unknown[]) {
      const options = (args.length > 1 ? args[0] : {}) as { ifAvailable?: boolean }
      const fn = args[args.length - 1] as (lock: object | null) => Promise<unknown>
      if (held.has(name)) {
        if (options.ifAvailable) return fn(null)
        await new Promise<void>((resolve) => queue.set(name, [...(queue.get(name) ?? []), resolve]))
      }
      held.add(name)
      try {
        return await fn({ name })
      } finally {
        release(name)
      }
    },
  }
}

function stubEngine(order: string[] = []) {
  let held = false
  let finishCycle: () => void = () => {}
  const engine = {
    config: { ns: 'fs1test' },
    holdCycles: vi.fn(() => {
      held = true
      finishCycle()
    }),
    allowCycles: vi.fn(() => {
      held = false
    }),
    isEnabled: vi.fn(async () => true),
    getStatus: () => ({ phase: 'idle' }),
    cycle: vi.fn(async () => {
      if (held) return { ok: false }
      // 同期の途中（holdCycles で区切りよくやめる）
      await new Promise<void>((resolve) => (finishCycle = resolve))
      order.push('cycle-finished')
      return { ok: !held }
    }),
  }
  return engine
}

describe('同期と同時に行えない操作', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('実行中の同期をやめさせてから行い、終わるまで新しい同期を始めない', async () => {
    vi.stubGlobal('navigator', { locks: fakeLocks() })
    const order: string[] = []
    const engine = stubEngine(order)
    const scheduler = new SyncScheduler(engine as unknown as SyncEngine, {} as ArchiveDB)
    const running = scheduler.syncNow()
    await vi.waitFor(() => expect(engine.cycle).toHaveBeenCalledTimes(1))

    const onWait = vi.fn()
    const exclusive = scheduler.runExclusive(async () => {
      order.push('exclusive')
      // この間に「今すぐ同期」が押されても始めない
      await scheduler.syncNow()
      return 'done'
    }, onWait)
    await running
    expect(await exclusive).toBe('done')
    expect(onWait).toHaveBeenCalledTimes(1)
    expect(engine.holdCycles).toHaveBeenCalledTimes(1)
    expect(engine.cycle).toHaveBeenCalledTimes(1)
    expect(engine.allowCycles).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['cycle-finished', 'exclusive'])
  })

  it('同期していなければ待たずに行う', async () => {
    vi.stubGlobal('navigator', { locks: fakeLocks() })
    const engine = stubEngine()
    const scheduler = new SyncScheduler(engine as unknown as SyncEngine, {} as ArchiveDB)
    const onWait = vi.fn()
    expect(await scheduler.runExclusive(async () => 42, onWait)).toBe(42)
    expect(onWait).not.toHaveBeenCalled()
    expect(engine.allowCycles).toHaveBeenCalledTimes(1)
  })

  it('失敗しても、同期を再開できる状態に戻す', async () => {
    const engine = stubEngine()
    const scheduler = new SyncScheduler(engine as unknown as SyncEngine, {} as ArchiveDB)
    await expect(scheduler.runExclusive(async () => Promise.reject(new Error('失敗')))).rejects.toThrow('失敗')
    expect(engine.allowCycles).toHaveBeenCalledTimes(1)
  })
})
