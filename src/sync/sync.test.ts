import { describe, expect, it } from 'vitest'
import { aggregatePhotoIds, buildAggregates, hashAggregate } from '../db/aggregates'
import type { ArchiveDB } from '../db/db'
import {
  addGroupMembers,
  addPhoto,
  addRelation,
  addToFolder,
  createFolder,
  deleteFolder,
  deleteGroup,
  deleteMemory,
  deleteMusic,
  linkMusic,
  loadSnapshot,
  removeRelation,
  saveGroup,
  saveMemory,
  saveMusic,
  setOwnerPhotos,
} from '../db/repo'
import { restoreFromHistory, restoreFromTrash } from '../db/trash'
import type { PhotoData } from '../domain/types'
import { fakeImage, freshDb, memoryInput, seedArchive } from '../test/fixtures'
import { applyRemote, photosToFetch } from './apply'
import { ensureDeviceId, localItems, scanChanges, type SyncItem } from './local'
import { collectRemote } from './merge'
import {
  autoStamp,
  encodeStamp,
  isStamp,
  observe,
  stampAuthor,
  stampClock,
  tick,
  ZERO_CLOCK,
} from './stamp'

// ───────────────────────── 模擬の端末とドライブ ─────────────────────────

interface Device {
  name: string
  db: ArchiveDB
  id: string
}

function makeWorld() {
  let clockMs = Date.now()
  const later = (ms = 1000) => (clockMs += ms)
  /** 端末ID → その端末の同期ファイルの内容 */
  const files = new Map<string, SyncItem[]>()
  /** ドライブにある写真 */
  const photos = new Map<string, PhotoData>()

  async function device(name: string): Promise<Device> {
    const db = freshDb()
    await db.open()
    return { name, db, id: await ensureDeviceId(db) }
  }

  /** 変更を見つけて、同期ファイル（と写真）をドライブに書く */
  async function push(dev: Device) {
    const scan = await scanChanges(dev.db, dev.id, later())
    const items = localItems(scan)
    for (const item of items) {
      for (const pid of item.data ? aggregatePhotoIds(item.data) : []) {
        const data = await dev.db.photoData.get(pid)
        if (data && !photos.has(pid)) photos.set(pid, data)
      }
    }
    files.set(dev.id, structuredClone(items))
  }

  /** ほかの端末の同期ファイルを取り込む */
  async function pull(dev: Device, opts: { withoutPhotos?: boolean; missing?: Set<string> } = {}) {
    const others = [...files].filter(([id]) => id !== dev.id).map(([, items]) => structuredClone(items))
    const remote = collectRemote(others)
    if (!opts.withoutPhotos) {
      for (const pid of await photosToFetch(dev.db, remote, dev.id)) {
        const data = photos.get(pid)
        if (data) await dev.db.photoData.put(data)
      }
    }
    return applyRemote(dev.db, { deviceId: dev.id, remote, nowMs: later(), missingPhotos: opts.missing })
  }

  /** すべての端末がそろうまで同期する */
  async function converge(devices: Device[]) {
    for (let round = 0; round < 5; round++) {
      for (const d of devices) {
        await pull(d)
        await push(d)
      }
    }
  }

  return { device, push, pull, converge, later, files, photos }
}

async function contents(dev: Device): Promise<Map<string, string>> {
  const aggs = buildAggregates(await loadSnapshot(dev.db))
  return new Map([...aggs].map(([k, a]) => [k, hashAggregate(a)]))
}

async function expectSame(devices: Device[]) {
  const [first, ...rest] = devices
  const base = await contents(first)
  for (const d of rest) {
    const other = await contents(d)
    expect([...other.keys()].sort(), `${d.name} のまとまり`).toEqual([...base.keys()].sort())
    for (const [k, h] of base) expect(other.get(k), `${d.name} の ${k}`).toBe(h)
  }
}

/** 参照先のない関連・前後関係・フォルダの項目、重複した iTunes の曲がないこと */
async function expectConsistent(dev: Device) {
  const s = await loadSnapshot(dev.db)
  const memories = new Set(s.memories.map((m) => m.id))
  const music = new Set(s.music.map((m) => m.id))
  const groups = new Set(s.groups.map((g) => g.id))
  for (const l of s.memoryMusic) {
    expect(memories.has(l.memoryId), `${dev.name}: 曲の関連の思い出`).toBe(true)
    expect(music.has(l.musicId), `${dev.name}: 曲の関連の曲`).toBe(true)
  }
  for (const l of s.memoryGroups) {
    expect(memories.has(l.memoryId)).toBe(true)
    expect(groups.has(l.groupId), `${dev.name}: グループの関連`).toBe(true)
  }
  for (const r of s.relations) {
    expect(memories.has(r.aId) && memories.has(r.bId), `${dev.name}: 前後関係`).toBe(true)
  }
  for (const f of s.folders) for (const id of f.musicIds) expect(music.has(id), `${dev.name}: フォルダの曲`).toBe(true)
  const tracks = s.music.map((m) => m.itunesTrackId).filter((t) => t !== null)
  expect(new Set(tracks).size, `${dev.name}: 重複した曲`).toBe(tracks.length)
  for (const p of s.photos) {
    if (p.ownerType === 'draft') continue
    expect(await dev.db.photoData.get(p.id), `${dev.name}: 写真のデータ`).toBeDefined()
  }
}

const itunesSong = (trackId: number, title = `曲${trackId}`) => ({
  title,
  artist: 'アーティスト',
  album: '',
  source: 'itunes' as const,
  itunesTrackId: trackId,
  artworkUrl: null,
  trackViewUrl: null,
  releaseDate: null,
})

async function rename(db: ArchiveDB, memoryId: string, title: string) {
  await db.memories.update(memoryId, { title, updatedAt: new Date().toISOString() })
}

// ───────────────────────── 版 ─────────────────────────

describe('版（ハイブリッド論理時計）', () => {
  it('文字列の大小で新旧が決まり、自動の版はもとの版と、そのあとの変更の間に入る', () => {
    const a = encodeStamp({ t: 1_000, c: 0 }, 'aaaaaaaaaaaa')
    const b = encodeStamp({ t: 1_000, c: 1 }, '000000000000')
    const c = encodeStamp({ t: 1_001, c: 0 }, '000000000000')
    expect(a < b && b < c).toBe(true)
    const auto = autoStamp(a, 'zzzzzzzzzzzz')
    expect(a < auto && auto < b).toBe(true)
    expect(autoStamp(auto, '000000000000') > auto).toBe(true)
    expect(autoStamp(auto, '000000000000') < b).toBe(true)
    expect(isStamp(a) && isStamp(auto)).toBe(true)
    expect(isStamp('x')).toBe(false)
    expect(stampAuthor(a)).toBe('aaaaaaaaaaaa')
    expect(stampAuthor(auto)).toBe('zzzzzzzzzzzz')
    expect(stampClock(auto)).toEqual({ t: 1_000, c: 0 })
  })

  it('時計は戻らず、見た版より新しい版を作る', () => {
    let clock = tick(ZERO_CLOCK, 5_000)
    expect(clock).toEqual({ t: 5_000, c: 0 })
    clock = tick(clock, 4_000) // 端末の時計が戻っても
    expect(clock).toEqual({ t: 5_000, c: 1 })
    clock = observe(clock, { t: 9_000, c: 3 }) // ほかの端末の時計が進んでいても
    clock = tick(clock, 6_000)
    expect(clock).toEqual({ t: 9_000, c: 4 })
  })
})

// ───────────────────────── 変更の見つけ方 ─────────────────────────

describe('変更の見つけ方', () => {
  it('新しい・変わった・なくなったまとまりに版を付け、変わっていなければ付けない', async () => {
    const w = makeWorld()
    const a = await w.device('A')
    const { m1, m2 } = await seedArchive(a.db)
    const first = await scanChanges(a.db, a.id, w.later())
    expect(first.created).toBeGreaterThan(0)
    const again = await scanChanges(a.db, a.id, w.later())
    expect(again.created + again.changed + again.deleted).toBe(0)

    const before = (await a.db.syncMeta.get(`m:${m1}`))!
    await rename(a.db, m1, '改題')
    await deleteMemory(a.db, m2)
    const next = await scanChanges(a.db, a.id, w.later())
    expect(next.changed).toBeGreaterThanOrEqual(1)
    expect(next.deleted).toBeGreaterThanOrEqual(1) // 思い出と、その前後関係
    const after = (await a.db.syncMeta.get(`m:${m1}`))!
    expect(after.v > before.v).toBe(true)
    // 自分の版に続けて変えたときは、もとにした版を引き継ぐ
    expect(after.b).toBe(before.b)
    const tomb = (await a.db.syncMeta.get(`m:${m2}`))!
    expect(tomb.d).toBe(1)
  })

  it('初めての実行では、それまでの記録の更新日時から版を作る', async () => {
    const w = makeWorld()
    const a = await w.device('A')
    const { m1 } = await seedArchive(a.db)
    await a.db.memories.update(m1, { updatedAt: '2020-01-01T00:00:00.000Z' })
    await scanChanges(a.db, a.id, w.later())
    const row = (await a.db.syncMeta.get(`m:${m1}`))!
    expect(stampClock(row.v).t).toBe(Date.parse('2020-01-01T00:00:00.000Z'))
    expect(row.b).toBeNull()
  })
})

// ───────────────────────── 2台の同期 ─────────────────────────

describe('同期（2台）', () => {
  it('記録と写真がもう1台に届く', async () => {
    const w = makeWorld()
    const a = await w.device('A')
    const b = await w.device('B')
    await seedArchive(a.db)
    await w.push(a)
    const result = await w.pull(b)
    expect(result.applied).toBeGreaterThan(0)
    expect(result.pending).toEqual([])
    await expectSame([a, b])
    await expectConsistent(b)
  })

  it('別々の記録を変えたときは、両方の変更が残る', async () => {
    const w = makeWorld()
    const a = await w.device('A')
    const b = await w.device('B')
    const { m1, m2 } = await seedArchive(a.db)
    await w.push(a)
    await w.pull(b)
    await w.push(b)
    await rename(a.db, m1, 'Aで変えた')
    await rename(b.db, m2, 'Bで変えた')
    await w.converge([a, b])
    await expectSame([a, b])
    expect((await b.db.memories.get(m1))!.title).toBe('Aで変えた')
    expect((await a.db.memories.get(m2))!.title).toBe('Bで変えた')
    expect(await a.db.history.count()).toBe(0)
    expect(await b.db.history.count()).toBe(0)
  })

  it('同じ記録を両方で変えたときは新しい方が残り、負けた版はその端末の「以前の内容」に残る', async () => {
    const w = makeWorld()
    const a = await w.device('A')
    const b = await w.device('B')
    const { m1 } = await seedArchive(a.db)
    await w.push(a)
    await w.pull(b)
    await w.push(b)
    await rename(a.db, m1, 'Aの変更（先）')
    await w.push(a) // A の版は先に付く
    await rename(b.db, m1, 'Bの変更（後）')
    await w.push(b)
    await w.converge([a, b])
    await expectSame([a, b])
    expect((await a.db.memories.get(m1))!.title).toBe('Bの変更（後）')
    const kept = await a.db.history.toArray()
    expect(kept).toHaveLength(1)
    expect(kept[0].reason).toBe('conflict')
    expect(kept[0].data.kind === 'm' && kept[0].data.memory.title).toBe('Aの変更（先）')
    expect(await b.db.history.count()).toBe(0)
  })

  it('同じ内容に変えたときは「以前の内容」に残さない', async () => {
    const w = makeWorld()
    const a = await w.device('A')
    const b = await w.device('B')
    const { m1 } = await seedArchive(a.db)
    await w.push(a)
    await w.pull(b)
    await w.push(b)
    const t = new Date().toISOString()
    await a.db.memories.update(m1, { title: '同じ', updatedAt: t })
    await b.db.memories.update(m1, { title: '同じ', updatedAt: t })
    await w.converge([a, b])
    await expectSame([a, b])
    expect(await a.db.history.count()).toBe(0)
    expect(await b.db.history.count()).toBe(0)
  })

  it('取り込んだ版に続けて何度変えても、重なりとは判断しない', async () => {
    const w = makeWorld()
    const a = await w.device('A')
    const b = await w.device('B')
    const { m1 } = await seedArchive(a.db)
    await w.push(a)
    await w.pull(b)
    await rename(b.db, m1, 'B1')
    await w.push(b)
    await w.pull(a) // A は B1 を取り込む
    await rename(a.db, m1, 'A1')
    await w.push(a)
    await rename(a.db, m1, 'A2')
    await w.push(a)
    await w.pull(b)
    expect((await b.db.memories.get(m1))!.title).toBe('A2')
    expect(await b.db.history.count()).toBe(0)
  })

  it('削除が届き、届いた端末では「最近削除した記録」から戻せる（戻すとほかの端末にも戻る）', async () => {
    const w = makeWorld()
    const a = await w.device('A')
    const b = await w.device('B')
    const { m1 } = await seedArchive(a.db)
    await w.converge([a, b])
    await deleteMemory(a.db, m1)
    await w.converge([a, b])
    expect(await b.db.memories.get(m1)).toBeUndefined()
    const trash = await b.db.trash.toArray()
    expect(trash).toHaveLength(1)
    expect(trash[0].origin).toBe('remote')
    // 写真のデータは残っている
    for (const id of trash[0].photoIds) expect(await b.db.photoData.get(id)).toBeDefined()
    expect((await restoreFromTrash(b.db, trash[0].id)).ok).toBe(true)
    await w.converge([a, b])
    expect((await a.db.memories.get(m1))!.title).toBe('入学式')
    await expectSame([a, b])
    await expectConsistent(a)
    await expectConsistent(b)
  })

  it('削除よりあとに直した記録は残り、消した端末にも戻る', async () => {
    const w = makeWorld()
    const a = await w.device('A')
    const b = await w.device('B')
    const { m1 } = await seedArchive(a.db)
    await w.converge([a, b])
    await deleteMemory(a.db, m1)
    await w.push(a)
    await rename(b.db, m1, '削除のあとに直した')
    await w.push(b)
    await w.converge([a, b])
    expect((await a.db.memories.get(m1))!.title).toBe('削除のあとに直した')
    await expectSame([a, b])
    await expectConsistent(a)
  })

  it('ほかの端末で削除された曲への関連は外れる（同時にほかの端末で付けた関連も）', async () => {
    const w = makeWorld()
    const a = await w.device('A')
    const b = await w.device('B')
    const { m1, m2, songA } = await seedArchive(a.db)
    await w.converge([a, b])
    await deleteMusic(a.db, songA)
    await w.push(a)
    await linkMusic(b.db, m2, songA) // B はまだ削除を知らない
    await w.push(b)
    await w.converge([a, b])
    await expectSame([a, b])
    await expectConsistent(a)
    await expectConsistent(b)
    expect(await b.db.music.get(songA)).toBeUndefined()
    const links = await b.db.memoryMusic.where('memoryId').anyOf([m1, m2]).toArray()
    expect(links.some((l) => l.musicId === songA)).toBe(false)
  })

  it('両方で同じ iTunes の曲を登録したら、先に登録した方にまとめる', async () => {
    const w = makeWorld()
    const a = await w.device('A')
    const b = await w.device('B')
    await w.converge([a, b])
    const first = await saveMusic(a.db, itunesSong(42))
    const mA = (await saveMemory(a.db, memoryInput({ title: 'A の思い出', songs: [{ musicId: first }] }))).id
    const fA = await createFolder(a.db, 'A のフォルダ', [first])
    await new Promise((r) => setTimeout(r, 5))
    const second = await saveMusic(b.db, itunesSong(42))
    const img = await addPhoto(b.db, 'music', second, fakeImage(7))
    await setOwnerPhotos(b.db, 'music', second, [img.id])
    const mB = (await saveMemory(b.db, memoryInput({ title: 'B の思い出', songs: [{ musicId: second }] }))).id
    await w.converge([a, b])
    await expectSame([a, b])
    await expectConsistent(a)
    await expectConsistent(b)
    expect(await a.db.music.count()).toBe(1)
    expect(await a.db.music.get(first)).toBeDefined()
    const linkB = await a.db.memoryMusic.where('memoryId').equals(mB).first()
    expect(linkB?.musicId).toBe(first)
    expect((await a.db.memoryMusic.where('memoryId').equals(mA).first())?.musicId).toBe(first)
    expect((await a.db.folders.get(fA))!.musicIds).toEqual([first])
    // 残す側に画像がなければ、まとめた曲の画像を移す
    const own = await a.db.photos.where('[ownerType+ownerId]').equals(['music', first]).toArray()
    expect(own.map((p) => p.id)).toEqual([img.id])
    // まとめただけなので、最近削除した記録には入れない
    expect(await a.db.trash.count()).toBe(0)
    expect(await b.db.trash.count()).toBe(0)
    expect((await b.db.syncMeta.get(`s:${second}`))!.i).toBe(`s:${first}`)
  })

  it('ほかの端末で削除された思い出との前後関係は外れる', async () => {
    const w = makeWorld()
    const a = await w.device('A')
    const b = await w.device('B')
    const { m1 } = await seedArchive(a.db)
    const m3 = (await saveMemory(a.db, memoryInput({ title: '3つめ' }))).id
    await w.converge([a, b])
    await deleteMemory(a.db, m3)
    await w.push(a)
    await addRelation(b.db, m1, m3, 'before') // B はまだ削除を知らない
    await w.push(b)
    await w.converge([a, b])
    await expectSame([a, b])
    await expectConsistent(a)
    await expectConsistent(b)
  })
})

// ───────────────────────── 最初の同期 ─────────────────────────

describe('最初の同期', () => {
  async function copyAll(from: ArchiveDB, to: ArchiveDB) {
    for (const table of from.dataTables) {
      const rows = await table.toArray()
      await to.table(table.name).bulkPut(rows)
    }
    await to.photoData.bulkPut(await from.photoData.toArray())
  }

  it('両方の記録を合わせる。同じ記録は、あとから直した方が残る', async () => {
    const w = makeWorld()
    const a = await w.device('A')
    const b = await w.device('B')
    const { m1, m2 } = await seedArchive(a.db)
    await copyAll(a.db, b.db) // ZIP で移したのと同じ状態
    await rename(b.db, m1, 'B であとから直した')
    await saveMemory(b.db, memoryInput({ title: 'B だけの思い出' }))
    await saveMemory(a.db, memoryInput({ title: 'A だけの思い出' }))
    await w.push(a)
    await w.push(b)
    await w.converge([a, b])
    await expectSame([a, b])
    expect((await a.db.memories.get(m1))!.title).toBe('B であとから直した')
    expect((await a.db.memories.get(m2))!.title).toBe('夏の終わり')
    const titles = (await a.db.memories.toArray()).map((m) => m.title)
    expect(titles).toContain('B だけの思い出')
    expect(titles).toContain('A だけの思い出')
    // 内容が違った記録は、負けた方の端末の「以前の内容」に残す。内容が同じ記録は残さない
    const kept = await a.db.history.toArray()
    expect(kept.map((h) => h.key)).toEqual([`m:${m1}`])
    expect(kept[0].data.kind === 'm' && kept[0].data.memory.title).toBe('入学式')
    expect(await b.db.history.count()).toBe(0)
  })

  it('ほかの端末で、記録の更新日時よりあとに削除された記録は、最近削除した記録に移す', async () => {
    const w = makeWorld()
    const a = await w.device('A')
    const b = await w.device('B')
    const { m1 } = await seedArchive(a.db)
    await copyAll(a.db, b.db)
    await w.push(a) // A は同期を始めている
    await deleteMemory(a.db, m1)
    await w.push(a)
    await w.push(b) // B はあとから同期を始める
    await w.converge([a, b])
    expect(await b.db.memories.get(m1)).toBeUndefined()
    expect((await b.db.trash.toArray()).map((t) => t.key)).toEqual([`m:${m1}`])
    await expectSame([a, b])
  })
})

// ───────────────────────── 写真 ─────────────────────────

describe('写真の取り込み', () => {
  it('写真のデータがまだなければ取り込まず、あとで取り込む', async () => {
    const w = makeWorld()
    const a = await w.device('A')
    const b = await w.device('B')
    const { m1 } = await seedArchive(a.db)
    await w.push(a)
    const first = await w.pull(b, { withoutPhotos: true })
    expect(first.pending).toContain(`m:${m1}`)
    expect(await b.db.memories.get(m1)).toBeUndefined()
    // 写真のない記録は取り込まれている
    expect(await b.db.music.count()).toBe(2)
    const second = await w.pull(b)
    expect(second.pending).toEqual([])
    await expectSame([a, b])
    await expectConsistent(b)
  })

  it('ドライブにない写真は、データがなくても取り込む', async () => {
    const w = makeWorld()
    const a = await w.device('A')
    const b = await w.device('B')
    const { m1 } = await seedArchive(a.db)
    await w.push(a)
    const ids = (await a.db.photos.where('ownerId').equals(m1).toArray()).map((p) => p.id)
    const result = await w.pull(b, { withoutPhotos: true, missing: new Set(ids) })
    expect(result.pending).toEqual([])
    expect(await b.db.memories.get(m1)).toBeDefined()
    // 版の内容は同じ（写真の情報はある）
    await expectSame([a, b])
  })
})

// ───────────────────────── いろいろな操作を混ぜても、そろう ─────────────────────────

describe('いろいろな操作を混ぜた同期', () => {
  function rng(seed: number) {
    let s = seed >>> 0
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0
      return s / 2 ** 32
    }
  }

  async function randomOp(dev: Device, rand: () => number) {
    const pick = <T,>(list: T[]): T | undefined => (list.length ? list[Math.floor(rand() * list.length)] : undefined)
    const s = await loadSnapshot(dev.db)
    const r = rand()
    const memory = pick(s.memories)
    const music = pick(s.music)
    const group = pick(s.groups)
    const folder = pick(s.folders)
    if (r < 0.14) {
      const songs = music ? [{ musicId: music.id }] : []
      await saveMemory(dev.db, memoryInput({ title: `思い出${Math.floor(rand() * 1000)}`, songs, groupIds: group ? [group.id] : [] }))
    } else if (r < 0.26 && memory) await rename(dev.db, memory.id, `改題${Math.floor(rand() * 1000)}`)
    else if (r < 0.32 && memory) await deleteMemory(dev.db, memory.id)
    else if (r < 0.44) await saveMusic(dev.db, itunesSong(1 + Math.floor(rand() * 4)))
    else if (r < 0.5 && music) await deleteMusic(dev.db, music.id)
    else if (r < 0.6 && memory && music) await linkMusic(dev.db, memory.id, music.id)
    else if (r < 0.68 && s.memories.length >= 2) {
      const [x, y] = [pick(s.memories)!, pick(s.memories)!]
      if (x.id !== y.id) await addRelation(dev.db, x.id, y.id, rand() < 0.5 ? 'before' : 'same')
    } else if (r < 0.72 && s.relations.length) await removeRelation(dev.db, pick(s.relations)!.id)
    else if (r < 0.78) await createFolder(dev.db, `フォルダ${Math.floor(rand() * 100)}`, music ? [music.id] : [])
    else if (r < 0.84 && folder && music) await addToFolder(dev.db, folder.id, [music.id])
    else if (r < 0.87 && folder) await deleteFolder(dev.db, folder.id)
    else if (r < 0.92) await saveGroup(dev.db, { name: `グループ${Math.floor(rand() * 100)}`, description: '', date: null, frameMode: 'auto', photoIds: [] })
    else if (r < 0.95 && group && memory) await addGroupMembers(dev.db, group.id, [memory.id])
    else if (r < 0.97 && group) await deleteGroup(dev.db, group.id)
    else await randomExtra(dev, rand)
  }

  /** 写真・最近削除した記録・以前の内容を使う操作 */
  async function randomExtra(dev: Device, rand: () => number) {
    const r = rand()
    const s = await loadSnapshot(dev.db)
    if (r < 0.3) {
      const draftId = `draft-${Math.floor(rand() * 1e9)}`
      const photo = await addPhoto(dev.db, 'draft', draftId, fakeImage(Math.floor(rand() * 1000)))
      await saveMemory(dev.db, memoryInput({ title: '写真つき', photoIds: [photo.id], coverPhotoId: photo.id }), { draftId })
    } else if (r < 0.5 && s.music.length) {
      const music = s.music[Math.floor(rand() * s.music.length)]
      const photo = await addPhoto(dev.db, 'music', music.id, fakeImage(Math.floor(rand() * 1000)))
      await setOwnerPhotos(dev.db, 'music', music.id, [photo.id])
    } else if (r < 0.8) {
      const trash = await dev.db.trash.toArray()
      if (trash.length) await restoreFromTrash(dev.db, trash[Math.floor(rand() * trash.length)].id)
    } else {
      const history = await dev.db.history.toArray()
      if (history.length) await restoreFromHistory(dev.db, history[Math.floor(rand() * history.length)].id)
    }
  }

  for (const seed of [1, 2, 3, 4, 5]) {
    it(`3台で変更と同期を混ぜても、最後はすべての端末が同じ内容になる（種 ${seed}）`, async () => {
      const w = makeWorld()
      const rand = rng(seed)
      const devices = [await w.device('A'), await w.device('B'), await w.device('C')]
      await seedArchive(devices[0].db)
      for (let step = 0; step < 60; step++) {
        const dev = devices[Math.floor(rand() * devices.length)]
        const r = rand()
        if (r < 0.55) await randomOp(dev, rand)
        else if (r < 0.8) await w.push(dev)
        else await w.pull(dev, { withoutPhotos: rand() < 0.2 })
      }
      await w.converge(devices)
      await expectSame(devices)
      for (const d of devices) await expectConsistent(d)
      // そろったあとは、同期しても変わらない
      const before = await Promise.all(devices.map((d) => d.db.syncMeta.toArray()))
      await w.converge(devices)
      const after = await Promise.all(devices.map((d) => d.db.syncMeta.toArray()))
      expect(after).toEqual(before)
    })
  }
})
