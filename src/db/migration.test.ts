import Dexie from 'dexie'
import { describe, expect, it } from 'vitest'
import { appendNotes, listenedFromNote, mergeSituationIntoBody, SITUATION_HEADING } from '../domain/migrations'
import { ArchiveDB, STORES } from './db'

describe('「当時の状況」の廃止に伴う移行', () => {
  it('文章の末尾に見出し付きで移す（空なら何もしない）', () => {
    expect(mergeSituationIntoBody('本文', '受験前だった')).toBe(`本文\n\n${SITUATION_HEADING}\n受験前だった`)
    expect(mergeSituationIntoBody('', '受験前だった')).toBe(`${SITUATION_HEADING}\n受験前だった`)
    expect(mergeSituationIntoBody('本文', '  ')).toBe('本文')
    expect(mergeSituationIntoBody('本文', undefined)).toBe('本文')
  })

  it('旧バージョン（v1）の端末内データを開くと、状況が文章へ移り項目は消える', async () => {
    const name = `migrate-${Math.random().toString(36).slice(2)}`
    // v1 の形式で保存されたデータを用意する
    const old = new Dexie(name)
    old.version(1).stores(STORES)
    await old.table('memories').bulkPut([
      { id: 'a', title: 'A', body: '桜の日', situation: '新しい制服で緊張していた' },
      { id: 'b', title: 'B', body: '', situation: '' },
    ])
    old.close()

    const db = new ArchiveDB(name)
    const a = (await db.memories.get('a')) as unknown as Record<string, unknown>
    const b = (await db.memories.get('b')) as unknown as Record<string, unknown>
    expect(a.body).toBe(`桜の日\n\n${SITUATION_HEADING}\n新しい制服で緊張していた`)
    expect('situation' in a).toBe(false)
    expect(b.body).toBe('')
    expect('situation' in b).toBe(false)
    db.close()
  })
})

describe('「聴き始めた日」の廃止に伴う移行', () => {
  it('1曲1行のメモにして文章の末尾に足す', () => {
    expect(listenedFromNote('チェリー', { start: { p: 'month', y: 1996, m: 4 } })).toBe('（チェリーを聴き始めた日：1996年4月）')
    expect(listenedFromNote('  ', { start: { p: 'year', y: 2001 } })).toBe('（曲を聴き始めた日：2001年）')
    expect(appendNotes('本文\n', ['a', 'b'])).toBe('本文\n\na\nb')
    expect(appendNotes('', ['a'])).toBe('a')
    expect(appendNotes('本文', [])).toBe('本文')
  })

  it('旧バージョン（v2）の端末内データを開くと、聴き始めた日が思い出の文章へ移り項目は消える', async () => {
    const name = `migrate-${Math.random().toString(36).slice(2)}`
    const old = new Dexie(name)
    old.version(2).stores(STORES)
    await old.table('music').bulkPut([
      { id: 'u1', title: 'チェリー', artist: 'スピッツ' },
      { id: 'u2', title: '空も飛べるはず', artist: 'スピッツ' },
    ])
    await old.table('memories').bulkPut([
      { id: 'a', title: 'A', body: '桜の日' },
      { id: 'b', title: 'B', body: '' },
      { id: 'c', title: 'C', body: 'そのまま' },
    ])
    await old.table('memoryMusic').bulkPut([
      // 並び順どおりに書かれること（保存順とは逆にしておく）
      { id: 'l2', memoryId: 'a', musicId: 'u2', order: 1, listenedFrom: { start: { p: 'year', y: 1994, approx: true } } },
      { id: 'l1', memoryId: 'a', musicId: 'u1', order: 0, listenedFrom: { start: { p: 'month', y: 1996, m: 4 } } },
      { id: 'l3', memoryId: 'b', musicId: 'u1', order: 0, listenedFrom: { start: { p: 'day', y: 1996, m: 4, d: 10 } } },
      { id: 'l4', memoryId: 'c', musicId: 'u2', order: 0, listenedFrom: null },
      // 壊れた日付は移さない
      { id: 'l5', memoryId: 'c', musicId: 'u1', order: 1, listenedFrom: { start: 'broken' } },
    ])
    old.close()

    const db = new ArchiveDB(name)
    const body = async (id: string) => (await db.memories.get(id))!.body
    expect(await body('a')).toBe('桜の日\n\n（チェリーを聴き始めた日：1996年4月）\n（空も飛べるはずを聴き始めた日：1994年頃）')
    expect(await body('b')).toBe('（チェリーを聴き始めた日：1996年4月10日）')
    expect(await body('c')).toBe('そのまま')
    const links = await db.memoryMusic.toArray()
    expect(links).toHaveLength(5)
    for (const l of links) expect('listenedFrom' in l).toBe(false)
    expect(await db.folders.count()).toBe(0)
    db.close()
  })
})
