import { describe, expect, it } from 'vitest'
import { aggKey, readAggregate } from '../../db/aggregates'
import { deleteMusic, loadSnapshot, saveMemory, saveMusic } from '../../db/repo'
import { freshDb, memoryInput, seedArchive } from '../../test/fixtures'
import { blockedReason, changedFields, daysLeft, describeAggregate, pathOfKey } from './aggregateView'
import { deriveArchive } from './archive'

describe('最近削除した記録・以前の内容の見せ方', () => {
  it('違う項目の名前を挙げる（同じなら空）', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const before = (await readAggregate(db, aggKey('m', ids.m1)))!
    expect(changedFields(before, before)).toEqual([])
    const m = before.kind === 'm' ? before.memory : null
    await saveMemory(db, memoryInput({ title: '卒業式', body: '別の文章', songs: [{ musicId: ids.songB }] }), { id: ids.m1 })
    const after = (await readAggregate(db, aggKey('m', ids.m1)))!
    const diff = changedFields(before, after)
    expect(diff).toContain('タイトル')
    expect(diff).toContain('文章')
    expect(diff).toContain('曲')
    expect(diff).not.toContain('年表での位置')
    expect(m?.title).not.toBe('卒業式')
    // 種類が違えば比べない
    const song = (await readAggregate(db, aggKey('s', ids.songA)))!
    expect(changedFields(before, song)).toEqual([])
  })

  it('内容の一覧には、日付・タイトル・曲名などを出す', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const archive = deriveArchive(await loadSnapshot(db))
    const memory = (await readAggregate(db, aggKey('m', ids.m1)))!
    const rows = Object.fromEntries(describeAggregate(memory, archive))
    expect(rows['タイトル']).toBe(archive.memoryById.get(ids.m1)!.title)
    expect(rows['日付']).toBeTruthy()
    expect(rows['曲']).toContain('チェリー')
    // 曲が見つからなければ、そのことを出す
    expect(Object.fromEntries(describeAggregate(memory, null))['曲']).toContain('削除された曲')
  })

  it('同じ記録・同じ iTunes の曲がすでにあれば、戻せない理由を返す', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const song = (await db.music.get(ids.songA))!
    await deleteMusic(db, ids.songA)
    const [entry] = await db.trash.toArray()
    expect(blockedReason(entry, deriveArchive(await loadSnapshot(db)))).toBeNull()
    const { id: _id, createdAt: _created, updatedAt: _updated, ...input } = song
    await saveMusic(db, input)
    expect(blockedReason(entry, deriveArchive(await loadSnapshot(db)))).toContain('同じ曲')
    // 同じ ID の記録がある
    await db.trash.put({ ...entry, id: 'again', key: aggKey('m', ids.m1), kind: 'm', data: (await readAggregate(db, aggKey('m', ids.m1)))! })
    const again = (await db.trash.get('again'))!
    expect(blockedReason(again, deriveArchive(await loadSnapshot(db)))).toContain('すでにある')
  })

  it('残りの日数と、記録を開く画面', () => {
    const now = Date.parse('2026-12-10T12:00:00.000Z')
    expect(daysLeft('2026-12-10T12:00:00.000Z', now)).toBe(30)
    // 画面を開いたあとに削除した記録（now より新しい）も30日まで
    expect(daysLeft('2026-12-10T12:00:05.000Z', now)).toBe(30)
    expect(daysLeft('2026-11-11T13:00:00.000Z', now)).toBe(2)
    expect(daysLeft('2026-11-10T13:00:00.000Z', now)).toBe(1)
    expect(daysLeft('2026-11-01T00:00:00.000Z', now)).toBe(0)
    expect(pathOfKey('m:abc')).toBe('/memory/abc')
    expect(pathOfKey('s:abc')).toBe('/songs/abc')
    expect(pathOfKey('g:abc')).toBe('/groups/abc')
    expect(pathOfKey('f:abc')).toBe('/songs/folders/abc')
    expect(pathOfKey('r:abc')).toBeNull()
    expect(pathOfKey('x')).toBeNull()
  })
})
