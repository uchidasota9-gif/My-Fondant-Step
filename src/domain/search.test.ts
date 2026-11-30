import { describe, expect, it } from 'vitest'
import type { FuzzyDate } from './fuzzyDate'
import {
  buildSearchIndex,
  EMPTY_FILTERS,
  filtersToParams,
  normalizeText,
  paramsToFilters,
  search,
  type SearchFilters,
} from './search'
import type { ArchiveSnapshot, Memory } from './types'

const now = '2026-01-01T00:00:00.000Z'
function memory(id: string, title: string, date: FuzzyDate, extra: Partial<Memory> = {}): Memory {
  return {
    id,
    title,
    body: '',
    date,
    grade: null,
    age: '',
    affiliations: [],
    place: '',
    situation: '',
    placement: { posKey: null, tieOrder: 0, locked: false },
    coverPhotoId: null,
    createdAt: now,
    updatedAt: now,
    ...extra,
  }
}

const snapshot: ArchiveSnapshot = {
  memories: [
    memory('m1', '入学式', { start: { p: 'day', y: 2024, m: 4, d: 12 } }, { body: '桜がきれいだった', place: '東京', affiliations: ['○○高校'] }),
    memory('m2', '夏合宿', { start: { p: 'month', y: 2024, m: 8 } }, { affiliations: ['○○高校', '吹奏楽部'], grade: { stage: 'high', year: 1, label: '' } }),
    memory('m3', 'あの年', { start: { p: 'year', y: 2023 } }),
  ],
  music: [
    { id: 'u1', title: 'チェリー', artist: 'スピッツ', album: '', source: 'manual', itunesTrackId: null, artworkUrl: null, trackViewUrl: null, releaseDate: null, createdAt: now, updatedAt: now },
    { id: 'u2', title: 'Summer', artist: 'Joe', album: '', source: 'manual', itunesTrackId: null, artworkUrl: null, trackViewUrl: null, releaseDate: null, createdAt: now, updatedAt: now },
  ],
  groups: [{ id: 'g1', name: '高校時代', description: '青春の日々', date: null, coverPhotoId: null, frameMode: 'auto', createdAt: now, updatedAt: now }],
  memoryMusic: [
    { id: 'l1', memoryId: 'm1', musicId: 'u1', order: 0, listenedFrom: null, createdAt: now },
    { id: 'l2', memoryId: 'm2', musicId: 'u2', order: 0, listenedFrom: null, createdAt: now },
  ],
  memoryGroups: [{ id: 'g-l1', memoryId: 'm2', groupId: 'g1', createdAt: now }],
  relations: [],
  photos: [],
}
const order = ['m3', 'm1', 'm2']
const index = buildSearchIndex(snapshot)
const run = (q: string, f: Partial<SearchFilters> = {}) => search(snapshot, index, order, q, { ...EMPTY_FILTERS, ...f })

describe('全文検索', () => {
  it('表記の揺れを吸収する', () => {
    expect(normalizeText('ＡＢＣ　ﾁｪﾘｰ')).toBe('abc ちぇりー')
    expect(run('ちぇりー').memoryIds).toEqual(['m1'])
    expect(run('SUMMER').memoryIds).toEqual(['m2'])
  })

  it('曲名・アーティスト・文章・場所・所属・グループ名・説明を対象にする', () => {
    expect(run('スピッツ').memoryIds).toEqual(['m1'])
    expect(run('桜').memoryIds).toEqual(['m1'])
    expect(run('東京').memoryIds).toEqual(['m1'])
    expect(run('吹奏楽').memoryIds).toEqual(['m2'])
    expect(run('青春').memoryIds).toEqual(['m2'])
    expect(run('高校時代').groupIds).toEqual(['g1'])
  })

  it('複数語はすべてを含むもの', () => {
    expect(run('高校 桜').memoryIds).toEqual(['m1'])
  })
})

describe('絞り込み', () => {
  it('年・季節・グループ・所属・学年を組み合わせられる', () => {
    expect(run('', { years: [2024] }).memoryIds).toEqual(['m1', 'm2'])
    expect(run('', { seasons: ['summer'] }).memoryIds).toEqual(['m2'])
    // 「2023年」だけの記録は季節不明なので季節の絞り込みには出ない
    expect(run('', { seasons: ['spring', 'summer', 'autumn', 'winter'] }).memoryIds).toEqual(['m1', 'm2'])
    expect(run('', { groupIds: ['g1'] }).memoryIds).toEqual(['m2'])
    expect(run('', { affiliations: ['○○高校'], years: [2024] }).memoryIds).toEqual(['m1', 'm2'])
    expect(run('', { grades: ['high:1'] }).memoryIds).toEqual(['m2'])
    expect(run('桜', { years: [2023] }).memoryIds).toEqual([])
  })

  it('期間と曲・アーティスト', () => {
    expect(run('', { rangeFrom: { y: 2024, m: 5 }, rangeTo: { y: 2024, m: 12 } }).memoryIds).toEqual(['m2'])
    expect(run('', { rangeTo: { y: 2023, m: 12 } }).memoryIds).toEqual(['m3'])
    expect(run('', { musicIds: ['u1'] }).memoryIds).toEqual(['m1'])
    expect(run('', { artists: ['joe'] }).memoryIds).toEqual(['m2'])
  })

  it('URLとの相互変換', () => {
    const f: SearchFilters = { ...EMPTY_FILTERS, years: [2024], seasons: ['spring'], rangeFrom: { y: 2024, m: 4 }, groupIds: ['g1'], places: ['東京'] }
    const back = paramsToFilters(filtersToParams('桜', f))
    expect(back.query).toBe('桜')
    expect(back.filters).toEqual(f)
  })
})
