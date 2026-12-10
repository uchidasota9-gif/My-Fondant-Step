import { describe, expect, it } from 'vitest'
import { fakeImage, freshDb, memoryInput, seedArchive } from '../test/fixtures'
import { aggKey, buildAggregates, hashAggregate, readAggregate } from './aggregates'
import {
  addPhoto,
  cleanupOrphans,
  createFolder,
  deleteFolder,
  deleteGroup,
  deleteMemory,
  deleteMusic,
  loadSnapshot,
  saveMemory,
  saveMusic,
} from './repo'
import {
  captureHistory,
  deleteHistoryEntries,
  deleteTrashEntries,
  KEEP_DAYS,
  purgeExpired,
  restoreFromHistory,
  restoreFromTrash,
} from './trash'

const DAY = 86_400_000

describe('最近削除した記録', () => {
  it('思い出を戻すと、曲・グループとの関連、写真（代表写真を含む）、前後関係が元どおりになる', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const before = buildAggregates(await loadSnapshot(db))
    await deleteMemory(db, ids.m2)
    expect(await db.memories.get(ids.m2)).toBeUndefined()
    expect(await db.relations.count()).toBe(0)

    const [entry] = await db.trash.toArray()
    expect(entry).toMatchObject({ key: `m:${ids.m2}`, kind: 'm', title: '夏の終わり', origin: 'local' })
    expect(await restoreFromTrash(db, entry.id)).toEqual({ ok: true, key: `m:${ids.m2}` })

    const after = buildAggregates(await loadSnapshot(db))
    expect(hashAggregate(after.get(`m:${ids.m2}`)!)).toBe(hashAggregate(before.get(`m:${ids.m2}`)!))
    expect((await db.relations.toArray()).map((r) => r.id)).toEqual(['rel-1'])
    expect(await db.trash.count()).toBe(0)
  })

  it('写真のある思い出を戻すと、写真のデータと代表写真も戻る', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    await deleteMemory(db, ids.m1)
    const [entry] = await db.trash.toArray()
    await restoreFromTrash(db, entry.id)
    const m1 = await db.memories.get(ids.m1)
    expect(m1?.coverPhotoId).toBe(ids.p2)
    const photos = await db.photos.where('[ownerType+ownerId]').equals(['memory', ids.m1]).sortBy('order')
    expect(photos.map((p) => p.id)).toEqual([ids.p1, ids.p2])
    expect(await db.photoData.count()).toBe(2)
  })

  it('削除のあとで曲やグループが消えていれば、その関連だけを外して戻す', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    await deleteMemory(db, ids.m1)
    await deleteMusic(db, ids.songA)
    await deleteGroup(db, ids.groupId)
    const entry = (await db.trash.toArray()).find((e) => e.key === `m:${ids.m1}`)!
    await restoreFromTrash(db, entry.id)
    const agg = await db.transaction('r', [db.memories, db.memoryMusic, db.memoryGroups, db.photos], () =>
      readAggregate(db, `m:${ids.m1}`),
    )
    expect(agg?.kind).toBe('m')
    if (agg?.kind !== 'm') return
    expect(agg.songs.map((l) => [l.musicId, l.order])).toEqual([[ids.songB, 0]])
    expect(agg.groups).toEqual([])
    expect(agg.photos).toHaveLength(2)
  })

  it('曲を戻すと、使われていた思い出の元の位置とフォルダの元の位置にも戻る', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const other = await saveMusic(db, {
      title: '別の曲',
      artist: '',
      album: '',
      source: 'manual',
      itunesTrackId: null,
      artworkUrl: null,
      trackViewUrl: null,
      releaseDate: null,
    })
    const folderId = await createFolder(db, 'お気に入り', [ids.songB, ids.songA, other])
    await deleteMusic(db, ids.songA)
    expect((await db.folders.get(folderId))?.musicIds).toEqual([ids.songB, other])
    const [entry] = await db.trash.toArray()
    expect(entry.usage.songLinks?.map((l) => l.memoryId).sort()).toEqual([ids.m1, ids.m2].sort())

    await restoreFromTrash(db, entry.id)
    const m1Links = (await db.memoryMusic.where('memoryId').equals(ids.m1).toArray()).sort((a, b) => a.order - b.order)
    expect(m1Links.map((l) => l.musicId)).toEqual([ids.songA, ids.songB])
    expect(await db.memoryMusic.where('memoryId').equals(ids.m2).count()).toBe(1)
    expect((await db.folders.get(folderId))?.musicIds).toEqual([ids.songB, ids.songA, other])
  })

  it('グループを戻すと、所属していた思い出にも戻る', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    await deleteGroup(db, ids.groupId)
    await deleteMemory(db, ids.m2)
    const entry = (await db.trash.toArray()).find((e) => e.key === `g:${ids.groupId}`)!
    await restoreFromTrash(db, entry.id)
    const members = await db.memoryGroups.where('groupId').equals(ids.groupId).toArray()
    // 削除されたままの思い出には戻さない
    expect(members.map((l) => l.memoryId)).toEqual([ids.m1])
  })

  it('フォルダを戻すと、残っている曲だけで戻る', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const folderId = await createFolder(db, 'まとめ', [ids.songA, ids.songB])
    await deleteFolder(db, folderId)
    await deleteMusic(db, ids.songB)
    const entry = (await db.trash.toArray()).find((e) => e.key === `f:${folderId}`)!
    await restoreFromTrash(db, entry.id)
    expect((await db.folders.get(folderId))?.musicIds).toEqual([ids.songA])
  })

  it('同じ記録がすでにあれば戻さない', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    await deleteMemory(db, ids.m3)
    const [entry] = await db.trash.toArray()
    expect((await restoreFromTrash(db, entry.id)).ok).toBe(true)
    // 同じ ID の記録がある状態で、もう一度戻そうとする
    await db.trash.put(entry)
    const result = await restoreFromTrash(db, entry.id)
    expect(result.ok).toBe(false)
    expect(await db.memories.count()).toBe(3)
  })

  it('同じ iTunes の曲がすでに登録されていれば、曲を戻さない（同じ曲が2つにならない）', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const song = (await db.music.get(ids.songA))!
    await deleteMusic(db, ids.songA)
    // 削除したあとに、同じ曲を登録し直した
    const { id: _id, createdAt: _c, updatedAt: _u, ...input } = song
    await saveMusic(db, input)
    const [entry] = await db.trash.toArray()
    const result = await restoreFromTrash(db, entry.id)
    expect(result).toEqual({ ok: false, reason: '同じ曲がすでに登録されているため、戻せません' })
    expect(await db.music.where('itunesTrackId').equals(song.itunesTrackId!).count()).toBe(1)
    expect(await db.trash.count()).toBe(1)
  })

  it('30日を過ぎたものは掃除され、写真のデータも消える', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    await deleteMemory(db, ids.m1)
    await deleteMemory(db, ids.m3)
    const old = (await db.trash.toArray()).find((e) => e.key === `m:${ids.m1}`)!
    await db.trash.put({ ...old, deletedAt: new Date(Date.now() - (KEEP_DAYS + 1) * DAY).toISOString() })
    expect(await purgeExpired(db)).toBe(1)
    expect((await db.trash.toArray()).map((e) => e.key)).toEqual([`m:${ids.m3}`])
    expect(await db.photoData.count()).toBe(0)
  })

  it('起動時の点検でも、最近削除した記録の写真のデータは消さない', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    await deleteMemory(db, ids.m1)
    await cleanupOrphans(db)
    expect(await db.photoData.count()).toBe(2)
  })
})

describe('以前の内容', () => {
  it('以前の内容に戻すと、戻す前の内容も以前の内容に残る', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const key = aggKey('m', ids.m3)
    await db.transaction('rw', [db.memories, db.memoryMusic, db.memoryGroups, db.photos, db.history], () =>
      captureHistory(db, key, 'conflict'),
    )
    await saveMemory(db, memoryInput({ title: 'あの冬（直した）', date: { start: { p: 'season', y: 2024, s: 'winter' } } }), {
      id: ids.m3,
    })
    const [saved] = await db.history.toArray()
    expect(saved).toMatchObject({ key, reason: 'conflict', title: 'あの冬' })

    expect(await restoreFromHistory(db, saved.id)).toEqual({ ok: true, key })
    expect((await db.memories.get(ids.m3))?.title).toBe('あの冬')
    const rest = await db.history.toArray()
    expect(rest.map((e) => [e.reason, e.title])).toEqual([['restored', 'あの冬（直した）']])
  })

  it('以前の内容が持つ写真は、編集で外しても消えず、戻せる', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const key = aggKey('m', ids.m1)
    await db.transaction('rw', [db.memories, db.memoryMusic, db.memoryGroups, db.photos, db.history], () =>
      captureHistory(db, key, 'overwrite'),
    )
    // 写真を1枚外して保存する
    await saveMemory(
      db,
      memoryInput({ songs: [{ musicId: ids.songA }], photoIds: [ids.p1], coverPhotoId: ids.p1 }),
      { id: ids.m1 },
    )
    expect(await db.photos.count()).toBe(1)
    expect(await db.photoData.count()).toBe(2)

    const [entry] = await db.history.toArray()
    await restoreFromHistory(db, entry.id)
    const photos = await db.photos.where('[ownerType+ownerId]').equals(['memory', ids.m1]).sortBy('order')
    expect(photos.map((p) => p.id)).toEqual([ids.p1, ids.p2])
    expect((await db.memories.get(ids.m1))?.coverPhotoId).toBe(ids.p2)

    // 以前の内容をすべて消しても、使っている写真のデータは残る
    await deleteHistoryEntries(db)
    expect(await db.photoData.count()).toBe(2)
  })

  it('削除された記録の以前の内容に戻すと、記録が作り直される', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const photo = await addPhoto(db, 'memory', ids.m3, fakeImage(9))
    const key = aggKey('m', ids.m3)
    await db.transaction('rw', [db.memories, db.memoryMusic, db.memoryGroups, db.photos, db.history], () =>
      captureHistory(db, key, 'conflict'),
    )
    await deleteMemory(db, ids.m3)
    await deleteTrashEntries(db)
    // 以前の内容が写真のデータを持っている
    expect(await db.photoData.get(photo.id)).toBeTruthy()
    const [entry] = await db.history.toArray()
    await restoreFromHistory(db, entry.id)
    expect((await db.memories.get(ids.m3))?.title).toBe('あの冬')
    expect(await db.photos.get(photo.id)).toBeTruthy()
  })
})
