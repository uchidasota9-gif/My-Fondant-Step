import { describe, expect, it } from 'vitest'
import { fakeImage, freshDb, memoryInput, seedArchive } from '../test/fixtures'
import {
  addPhoto,
  cleanupOrphans,
  deleteGroup,
  deleteMemory,
  deleteMusic,
  discardDraft,
  linkMusic,
  loadSnapshot,
  saveDraft,
  saveMemory,
  setLocked,
  setPlacements,
  unlinkMusic,
} from './repo'

describe('思い出・曲・グループの多対多', () => {
  it('関連を保存し、曲を聴き始めた日を思い出ごとに持てる', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const s = await loadSnapshot(db)
    expect(s.memories).toHaveLength(3)
    const links = s.memoryMusic.filter((l) => l.memoryId === ids.m1).sort((a, b) => a.order - b.order)
    expect(links.map((l) => l.musicId)).toEqual([ids.songA, ids.songB])
    expect(links[0].listenedFrom).toEqual({ start: { p: 'day', y: 2024, m: 4, d: 10 } })
    // 同じ曲を別の思い出にも関連付けられる
    expect(s.memoryMusic.filter((l) => l.musicId === ids.songA)).toHaveLength(2)
    expect(s.memoryGroups.filter((l) => l.groupId === ids.groupId)).toHaveLength(2)
  })

  it('関連を解除しても曲と思い出は残る', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const link = (await db.memoryMusic.toArray()).find((l) => l.memoryId === ids.m1 && l.musicId === ids.songA)!
    await unlinkMusic(db, link.id)
    expect(await db.music.get(ids.songA)).toBeTruthy()
    expect(await db.memories.get(ids.m1)).toBeTruthy()
    const rest = await db.memoryMusic.where('memoryId').equals(ids.m1).toArray()
    expect(rest.map((l) => [l.musicId, l.order])).toEqual([[ids.songB, 0]])
  })

  it('既存の思い出に既存の曲を追加でき、重複は追加しない', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    expect((await linkMusic(db, ids.m3, ids.songB)).added).toBe(true)
    expect((await linkMusic(db, ids.m3, ids.songB)).added).toBe(false)
  })

  it('思い出を削除すると関連・前後関係・写真も消えるが、曲とグループは残る', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    await deleteMemory(db, ids.m1)
    expect(await db.music.count()).toBe(2)
    expect(await db.groups.count()).toBe(1)
    expect(await db.memoryMusic.where('memoryId').equals(ids.m1).count()).toBe(0)
    expect(await db.photos.count()).toBe(0)
    expect(await db.photoData.count()).toBe(0)
    await deleteMemory(db, ids.m2)
    expect(await db.relations.count()).toBe(0)
  })

  it('曲・グループを削除しても思い出は残る', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    await deleteMusic(db, ids.songA)
    await deleteGroup(db, ids.groupId)
    expect(await db.memories.count()).toBe(3)
    expect(await db.memoryMusic.where('musicId').equals(ids.songA).count()).toBe(0)
    expect(await db.memoryGroups.count()).toBe(0)
  })
})

describe('写真と下書き', () => {
  it('下書き中の写真は保存時に思い出のものになり、代表写真も保持される', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const photos = await db.photos.where('[ownerType+ownerId]').equals(['memory', ids.m1]).sortBy('order')
    expect(photos.map((p) => p.id)).toEqual([ids.p1, ids.p2])
    expect((await db.memories.get(ids.m1))!.coverPhotoId).toBe(ids.p2)
    expect(await db.drafts.count()).toBe(0)
  })

  it('編集で外した写真は削除され、並び替えが保存される', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const m = (await db.memories.get(ids.m1))!
    const links = await db.memoryMusic.where('memoryId').equals(ids.m1).sortBy('order')
    await saveMemory(
      db,
      memoryInput({
        songs: links.map((l) => ({ musicId: l.musicId, listenedFrom: l.listenedFrom })),
        photoIds: [ids.p2],
        coverPhotoId: ids.p1,
      }),
      { id: m.id },
    )
    expect(await db.photos.get(ids.p1)).toBeUndefined()
    expect(await db.photoData.get(ids.p1)).toBeUndefined()
    // 削除した写真を代表に指定していた場合は解除
    expect((await db.memories.get(ids.m1))!.coverPhotoId).toBeNull()
  })

  it('下書きを破棄すると、下書き中に追加した写真も消える', async () => {
    const db = freshDb()
    await saveDraft(db, { id: 'd', kind: 'memory', payload: { title: 'x' } })
    await addPhoto(db, 'draft', 'd', fakeImage(9))
    await discardDraft(db, 'd')
    expect(await db.photos.count()).toBe(0)
    expect(await db.photoData.count()).toBe(0)
  })
})

describe('表示位置と日付の独立', () => {
  it('位置を変えても日付は変わらない。日付を変えて範囲外になった位置は自動に戻る', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const before = (await db.memories.get(ids.m2))!
    await setPlacements(db, [{ id: ids.m2, placement: { ...before.placement, posKey: 19950 } }])
    const after = (await db.memories.get(ids.m2))!
    expect(after.date).toEqual(before.date)
    expect(after.placement.posKey).toBe(19950)
    const res = await saveMemory(db, memoryInput({ title: '夏の終わり', date: { start: { p: 'year', y: 2020 } } }), { id: ids.m2 })
    expect(res.positionReset).toBe(true)
    expect((await db.memories.get(ids.m2))!.placement.posKey).toBeNull()
  })

  it('ロックすると自動配置の位置で固定される', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    await setLocked(db, ids.m3, true, 20088.5)
    const m = (await db.memories.get(ids.m3))!
    expect(m.placement).toMatchObject({ locked: true, posKey: 20088.5 })
  })
})

describe('整合性の維持', () => {
  it('参照先のないデータを掃除する', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    await db.photoData.put({ id: 'orphan', full: new ArrayBuffer(1), thumb: new ArrayBuffer(1) })
    await db.memoryMusic.put({ id: 'bad', memoryId: 'nope', musicId: ids.songA, order: 0, listenedFrom: null, createdAt: '' })
    await db.photos.put({ id: 'oldDraft', ownerType: 'draft', ownerId: 'gone', order: 0, width: 1, height: 1, bytes: 1, thumbBytes: 1, createdAt: '2020-01-01T00:00:00Z' })
    const removed = await cleanupOrphans(db)
    expect(removed).toBe(3)
    expect(await db.photoData.get('orphan')).toBeUndefined()
    expect(await db.photoData.count()).toBe(2)
  })
})

describe('入力中に参照先が削除された場合', () => {
  it('削除済みのグループ・曲・写真は外して保存でき、代表写真も解除される', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    await deleteGroup(db, ids.groupId)
    await deleteMusic(db, ids.songB)
    const res = await saveMemory(
      db,
      memoryInput({
        title: '下書きから',
        songs: [{ musicId: ids.songA, listenedFrom: null }, { musicId: ids.songB, listenedFrom: null }],
        groupIds: [ids.groupId],
        photoIds: ['missing-photo'],
        coverPhotoId: 'missing-photo',
      }),
    )
    const m = (await db.memories.get(res.id))!
    expect(m.coverPhotoId).toBeNull()
    expect((await db.memoryMusic.where('memoryId').equals(res.id).toArray()).map((l) => l.musicId)).toEqual([ids.songA])
    expect(await db.memoryGroups.where('memoryId').equals(res.id).count()).toBe(0)
  })
})

describe('曲のまとめて登録', () => {
  it('既存の曲・一覧内の重複はスキップし、1つのトランザクションで登録する', async () => {
    const db = freshDb()
    await seedArchive(db) // チェリー（iTunes 1440747285）と「自作の歌／友人」がある
    const { addMusicBulk } = await import('./repo')
    const manual = (title: string, artist: string) => ({
      title, artist, album: '', source: 'manual' as const, itunesTrackId: null, artworkUrl: null, trackViewUrl: null, releaseDate: null,
    })
    const result = await addMusicBulk(db, [
      { ...manual('チェリー', 'スピッツ'), source: 'itunes', itunesTrackId: 1440747285 },
      manual('自作の歌', '友人'),
      manual('新しい歌', '誰か'),
      manual('新しい歌', '誰か'),
      manual('ﾛﾋﾞﾝｿﾝ', 'スピッツ'),
      manual('  ', 'x'),
    ])
    expect(result).toEqual({ added: 2, skipped: 4 })
    expect((await db.music.toArray()).map((m) => m.title).sort()).toEqual(['チェリー', 'ﾛﾋﾞﾝｿﾝ', '新しい歌', '自作の歌'].sort())
  })
})
