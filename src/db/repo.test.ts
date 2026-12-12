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
  saveMusic,
  setLocked,
  setPlacements,
  unlinkMusic,
} from './repo'

describe('思い出・曲・グループの多対多', () => {
  it('関連を曲の並び順どおりに保存し、同じ曲を複数の思い出に関連付けられる', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const s = await loadSnapshot(db)
    expect(s.memories).toHaveLength(3)
    const links = s.memoryMusic.filter((l) => l.memoryId === ids.m1).sort((a, b) => a.order - b.order)
    expect(links.map((l) => l.musicId)).toEqual([ids.songA, ids.songB])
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
        songs: links.map((l) => ({ musicId: l.musicId })),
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
    await db.memoryMusic.put({ id: 'bad', memoryId: 'nope', musicId: ids.songA, order: 0, createdAt: '' })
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
        songs: [{ musicId: ids.songA }, { musicId: ids.songB }],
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
    expect(result).toMatchObject({ added: 2, skipped: 4, folderId: null })
    // 登録済みの曲も含め、一覧に出てきた曲が順に（重複なく）返る
    expect(result.musicIds).toHaveLength(4)
    expect((await db.music.toArray()).map((m) => m.title).sort()).toEqual(['チェリー', 'ﾛﾋﾞﾝｿﾝ', '新しい歌', '自作の歌'].sort())
    expect(await db.folders.count()).toBe(0)
  })
})

describe('曲のフォルダ', () => {
  const manual = (title: string, artist = '誰か') => ({
    title, artist, album: '', source: 'manual' as const, itunesTrackId: null, artworkUrl: null, trackViewUrl: null, releaseDate: null,
  })
  const titlesOf = async (db: ReturnType<typeof freshDb>, folderId: string) => {
    const folder = (await db.folders.get(folderId))!
    return Promise.all(folder.musicIds.map(async (id) => (await db.music.get(id))!.title))
  }

  it('まとめて登録した曲は、登録済みの曲も含めてプレイリストの順にフォルダへ入る', async () => {
    const db = freshDb()
    await seedArchive(db)
    const { addMusicBulk } = await import('./repo')
    const res = await addMusicBulk(
      db,
      [manual('一曲目'), { ...manual('チェリー', 'スピッツ'), source: 'itunes', itunesTrackId: 1440747285 }, manual('三曲目'), manual('一曲目')],
      { name: '  夏のプレイリスト  ', source: 'youtube', sourceId: 'PL123' },
    )
    expect(res.added).toBe(2)
    const folder = (await db.folders.get(res.folderId!))!
    expect(folder).toMatchObject({ name: '夏のプレイリスト', source: 'youtube', sourceId: 'PL123' })
    expect(await titlesOf(db, folder.id)).toEqual(['一曲目', 'チェリー', '三曲目'])
  })

  it('同じフォルダへもう一度まとめて登録すると、新しい曲だけ末尾に足される', async () => {
    const db = freshDb()
    const { addMusicBulk } = await import('./repo')
    const first = await addMusicBulk(db, [manual('A'), manual('B')], { name: 'P', source: 'youtube', sourceId: 'PL1' })
    const again = await addMusicBulk(db, [manual('B'), manual('C'), manual('A')], {
      id: first.folderId!, name: 'P', source: 'youtube', sourceId: 'PL1',
    })
    expect(again.folderId).toBe(first.folderId)
    expect(again).toMatchObject({ added: 1, skipped: 2 })
    expect(await db.folders.count()).toBe(1)
    expect(await titlesOf(db, first.folderId!)).toEqual(['A', 'B', 'C'])
  })

  it('名前の変更・曲の追加と取り外し（元の位置に戻せる）・フォルダの削除では曲は消えない', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const { createFolder, renameFolder, addToFolder, removeFromFolder, reinsertIntoFolder, deleteFolder } = await import('./repo')
    const folderId = await createFolder(db, '', [ids.songA, 'missing'])
    expect((await db.folders.get(folderId))!).toMatchObject({ name: '名前のないフォルダ', source: 'manual', musicIds: [ids.songA] })
    await renameFolder(db, folderId, ' お気に入り ')
    await addToFolder(db, folderId, [ids.songB, ids.songA])
    expect((await db.folders.get(folderId))!).toMatchObject({ name: 'お気に入り', musicIds: [ids.songA, ids.songB] })
    const index = await removeFromFolder(db, folderId, ids.songA)
    expect(index).toBe(0)
    expect((await db.folders.get(folderId))!.musicIds).toEqual([ids.songB])
    await reinsertIntoFolder(db, folderId, ids.songA, index)
    expect((await db.folders.get(folderId))!.musicIds).toEqual([ids.songA, ids.songB])
    await deleteFolder(db, folderId)
    expect(await db.folders.get(folderId)).toBeUndefined()
    expect(await db.music.count()).toBe(2)
  })

  it('曲をアプリから削除すると、すべてのフォルダからも外れる', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const { createFolder } = await import('./repo')
    const f1 = await createFolder(db, '1', [ids.songA, ids.songB])
    const f2 = await createFolder(db, '2', [ids.songB])
    await deleteMusic(db, ids.songB)
    expect((await db.folders.get(f1))!.musicIds).toEqual([ids.songA])
    expect((await db.folders.get(f2))!.musicIds).toEqual([])
  })
})

describe('曲を思い出から外す（曲の≡メニュー）', () => {
  it('選んだ思い出から外し、曲がそれだけの思い出は外さない。元に戻すと同じ位置に戻る', async () => {
    const db = freshDb()
    const ids = await seedArchive(db) // m1: [songA, songB]、m2: [songA]
    const { unlinkMusicFromMemories, restoreMusicLinks } = await import('./repo')
    const res = await unlinkMusicFromMemories(db, ids.songA, [ids.m1, ids.m2, ids.m3])
    expect(res.blocked).toEqual([ids.m2])
    expect(res.removed.map((l) => l.memoryId)).toEqual([ids.m1])
    const after = await db.memoryMusic.where('memoryId').equals(ids.m1).sortBy('order')
    expect(after.map((l) => [l.musicId, l.order])).toEqual([[ids.songB, 0]])
    expect(await db.memoryMusic.where('memoryId').equals(ids.m2).count()).toBe(1)

    await restoreMusicLinks(db, res.removed)
    const restored = await db.memoryMusic.where('memoryId').equals(ids.m1).sortBy('order')
    expect(restored.map((l) => [l.musicId, l.order])).toEqual([[ids.songA, 0], [ids.songB, 1]])
    // 二重に戻しても増えない
    await restoreMusicLinks(db, res.removed)
    expect(await db.memoryMusic.where('memoryId').equals(ids.m1).count()).toBe(2)
  })
})

describe('曲をまとめて削除・フォルダからまとめて外す（選択モード）', () => {
  it('まとめて削除すると、関連付け・フォルダ・ジャケット画像も消え、元に戻すと元の位置に戻る', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const { createFolder, deleteMusicMany, restoreDeletedMusic, setOwnerPhotos } = await import('./repo')
    const songC = await saveMusic(db, {
      title: '三曲目', artist: '誰か', album: '', source: 'manual', itunesTrackId: null, artworkUrl: null, trackViewUrl: null, releaseDate: null,
    })
    const folderId = await createFolder(db, 'F', [ids.songA, songC, ids.songB])
    const art = await addPhoto(db, 'music', ids.songB, fakeImage(9))
    await setOwnerPhotos(db, 'music', ids.songB, [art.id])
    const linksBefore = (await db.memoryMusic.where('memoryId').equals(ids.m1).toArray()).sort((a, b) => a.order - b.order)
    expect(linksBefore.map((l) => l.musicId)).toEqual([ids.songA, ids.songB])

    const deleted = await deleteMusicMany(db, [ids.songA, ids.songB, 'missing'])
    expect(deleted.music.map((m) => m.id).sort()).toEqual([ids.songA, ids.songB].sort())
    expect(await db.music.count()).toBe(1)
    expect(await db.memoryMusic.where('musicId').anyOf([ids.songA, ids.songB]).count()).toBe(0)
    expect((await db.folders.get(folderId))!.musicIds).toEqual([songC])
    expect(await db.photos.get(art.id)).toBeUndefined()
    expect(await db.photoData.get(art.id)).toBeUndefined()
    // 思い出そのものは残る
    expect(await db.memories.count()).toBe(3)

    expect(await restoreDeletedMusic(db, deleted)).toBe(2)
    expect(await db.music.count()).toBe(3)
    const linksAfter = (await db.memoryMusic.where('memoryId').equals(ids.m1).toArray()).sort((a, b) => a.order - b.order)
    expect(linksAfter.map((l) => l.musicId)).toEqual([ids.songA, ids.songB])
    expect((await db.folders.get(folderId))!.musicIds).toEqual([ids.songA, songC, ids.songB])
    expect((await db.photos.get(art.id))?.ownerId).toBe(ids.songB)
    expect(await db.photoData.get(art.id)).toBeDefined()
    // 2回押しても二重には戻さない
    expect(await restoreDeletedMusic(db, deleted)).toBe(0)
    expect(await db.memoryMusic.where('memoryId').equals(ids.m1).count()).toBe(2)
  })

  it('元に戻すまでに削除された思い出・フォルダには戻さない', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const { createFolder, deleteFolder, deleteMusicMany, restoreDeletedMusic } = await import('./repo')
    const folderId = await createFolder(db, 'F', [ids.songA])
    const deleted = await deleteMusicMany(db, [ids.songA])
    await deleteMemory(db, ids.m1)
    await deleteFolder(db, folderId)
    expect(await restoreDeletedMusic(db, deleted)).toBe(1)
    const links = await db.memoryMusic.where('musicId').equals(ids.songA).toArray()
    expect(links.map((l) => l.memoryId)).not.toContain(ids.m1)
    expect(links.length).toBeGreaterThan(0)
    expect(await db.folders.count()).toBe(0)
  })

  it('フォルダからまとめて外し、元に戻すと元の位置に戻る（曲は残る）', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const { createFolder, removeManyFromFolder, reinsertManyIntoFolder } = await import('./repo')
    const songC = await saveMusic(db, {
      title: '三曲目', artist: '誰か', album: '', source: 'manual', itunesTrackId: null, artworkUrl: null, trackViewUrl: null, releaseDate: null,
    })
    const folderId = await createFolder(db, 'F', [ids.songA, songC, ids.songB])
    const removed = await removeManyFromFolder(db, folderId, [ids.songB, ids.songA])
    expect(removed).toEqual([
      { musicId: ids.songA, index: 0 },
      { musicId: ids.songB, index: 2 },
    ])
    expect((await db.folders.get(folderId))!.musicIds).toEqual([songC])
    expect(await db.music.count()).toBe(3)
    await reinsertManyIntoFolder(db, folderId, removed)
    expect((await db.folders.get(folderId))!.musicIds).toEqual([ids.songA, songC, ids.songB])
  })
})
