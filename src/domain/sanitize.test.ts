import { describe, expect, it } from 'vitest'
import { sanitizeSnapshot } from './sanitize'
import type { ArchiveSnapshot } from './types'

const t = '2026-01-01T00:00:00.000Z'
const empty: ArchiveSnapshot = { memories: [], music: [], groups: [], memoryMusic: [], memoryGroups: [], relations: [], photos: [], folders: [] }

describe('参照先のない関連を外す（表示用）', () => {
  it('参照先がそろっていれば、そのまま返す', () => {
    expect(sanitizeSnapshot(empty)).toBe(empty)
  })

  it('ない曲・グループ・思い出への関連、フォルダの項目を外す', () => {
    const memory = { id: 'm1' } as ArchiveSnapshot['memories'][number]
    const music = { id: 's1' } as ArchiveSnapshot['music'][number]
    const s: ArchiveSnapshot = {
      ...empty,
      memories: [memory],
      music: [music],
      memoryMusic: [
        { id: 'l1', memoryId: 'm1', musicId: 's1', order: 0, createdAt: t },
        { id: 'l2', memoryId: 'm1', musicId: 'gone', order: 1, createdAt: t },
      ],
      memoryGroups: [{ id: 'g1', memoryId: 'm1', groupId: 'gone', createdAt: t }],
      relations: [{ id: 'r1', aId: 'm1', bId: 'gone', type: 'before', createdAt: t }],
      folders: [{ id: 'f1', name: 'x', source: 'manual', sourceId: null, musicIds: ['gone', 's1'], createdAt: t, updatedAt: t }],
    }
    const out = sanitizeSnapshot(s)
    expect(out.memoryMusic.map((l) => l.id)).toEqual(['l1'])
    expect(out.memoryGroups).toEqual([])
    expect(out.relations).toEqual([])
    expect(out.folders[0].musicIds).toEqual(['s1'])
  })
})
