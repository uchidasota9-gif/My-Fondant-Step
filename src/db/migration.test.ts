import Dexie from 'dexie'
import { describe, expect, it } from 'vitest'
import { mergeSituationIntoBody, SITUATION_HEADING } from '../domain/migrations'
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
