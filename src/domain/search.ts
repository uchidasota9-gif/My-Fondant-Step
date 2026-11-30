/**
 * 全文検索と絞り込み。表記の揺れ（全角/半角・大文字/小文字・ひらがな/カタカナ）を吸収する。
 * 同じ種類の条件は「いずれか」、異なる種類の条件は「すべて」を満たすものを返す。
 */
import {
  dateInterval,
  dayNumber,
  intervalsOverlap,
  type Interval,
  type Season,
  seasonsOfInterval,
  yearsOfInterval,
} from './fuzzyDate'
import { formatGrade, gradeKey } from './grade'
import type { ArchiveSnapshot, Id, Memory, Music, PeriodGroup } from './types'

export function normalizeText(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60))
    .replace(/\s+/g, ' ')
    .trim()
}

export function tokenize(query: string): string[] {
  return normalizeText(query).split(' ').filter(Boolean)
}

export interface YearMonth {
  y: number
  m: number
}

export interface SearchFilters {
  years: number[]
  rangeFrom: YearMonth | null
  rangeTo: YearMonth | null
  seasons: Season[]
  musicIds: Id[]
  artists: string[]
  groupIds: Id[]
  places: string[]
  affiliations: string[]
  grades: string[]
}

export const EMPTY_FILTERS: SearchFilters = {
  years: [],
  rangeFrom: null,
  rangeTo: null,
  seasons: [],
  musicIds: [],
  artists: [],
  groupIds: [],
  places: [],
  affiliations: [],
  grades: [],
}

export function activeFilterCount(f: SearchFilters): number {
  return (
    f.years.length +
    (f.rangeFrom || f.rangeTo ? 1 : 0) +
    f.seasons.length +
    f.musicIds.length +
    f.artists.length +
    f.groupIds.length +
    f.places.length +
    f.affiliations.length +
    f.grades.length
  )
}

/** 検索のための索引（スナップショットが変わったら作り直す） */
export interface SearchIndex {
  memoryText: Map<Id, string>
  musicByMemory: Map<Id, Music[]>
  groupsByMemory: Map<Id, PeriodGroup[]>
  musicText: Map<Id, string>
  groupText: Map<Id, string>
}

export function buildSearchIndex(s: ArchiveSnapshot): SearchIndex {
  const musicById = new Map(s.music.map((m) => [m.id, m]))
  const groupById = new Map(s.groups.map((g) => [g.id, g]))
  const musicByMemory = new Map<Id, Music[]>()
  for (const link of s.memoryMusic) {
    const music = musicById.get(link.musicId)
    if (music) musicByMemory.set(link.memoryId, [...(musicByMemory.get(link.memoryId) ?? []), music])
  }
  const groupsByMemory = new Map<Id, PeriodGroup[]>()
  for (const link of s.memoryGroups) {
    const group = groupById.get(link.groupId)
    if (group) groupsByMemory.set(link.memoryId, [...(groupsByMemory.get(link.memoryId) ?? []), group])
  }
  const musicText = new Map(s.music.map((m) => [m.id, normalizeText([m.title, m.artist, m.album].join(' '))]))
  const groupText = new Map(s.groups.map((g) => [g.id, normalizeText([g.name, g.description].join(' '))]))
  const memoryText = new Map<Id, string>()
  for (const m of s.memories) {
    const parts = [
      m.title,
      m.body,
      m.place,
      m.situation,
      m.affiliations.join(' '),
      formatGrade(m.grade),
      ...(musicByMemory.get(m.id) ?? []).map((x) => musicText.get(x.id) ?? ''),
      ...(groupsByMemory.get(m.id) ?? []).map((g) => groupText.get(g.id) ?? ''),
    ]
    memoryText.set(m.id, normalizeText(parts.join(' ')))
  }
  return { memoryText, musicByMemory, groupsByMemory, musicText, groupText }
}

function rangeInterval(f: SearchFilters): Interval | null {
  if (!f.rangeFrom && !f.rangeTo) return null
  const lo = f.rangeFrom ? dayNumber(f.rangeFrom.y, f.rangeFrom.m, 1) : -Infinity
  const hi = f.rangeTo
    ? dayNumber(f.rangeTo.m === 12 ? f.rangeTo.y + 1 : f.rangeTo.y, f.rangeTo.m === 12 ? 1 : f.rangeTo.m + 1, 1)
    : Infinity
  return [lo, hi]
}

export function matchesFilters(m: Memory, f: SearchFilters, index: SearchIndex): boolean {
  const iv = dateInterval(m.date)
  if (f.years.length) {
    const ys = yearsOfInterval(iv)
    if (!f.years.some((y) => ys.includes(y))) return false
  }
  const range = rangeInterval(f)
  if (range && !intervalsOverlap(iv, range)) return false
  if (f.seasons.length) {
    const ss = seasonsOfInterval(iv)
    if (!f.seasons.some((s) => ss.includes(s))) return false
  }
  const songs = index.musicByMemory.get(m.id) ?? []
  if (f.musicIds.length && !songs.some((x) => f.musicIds.includes(x.id))) return false
  if (f.artists.length) {
    const artists = songs.map((x) => normalizeText(x.artist))
    if (!f.artists.some((a) => artists.includes(normalizeText(a)))) return false
  }
  if (f.groupIds.length) {
    const gs = (index.groupsByMemory.get(m.id) ?? []).map((g) => g.id)
    if (!f.groupIds.some((g) => gs.includes(g))) return false
  }
  if (f.places.length && !f.places.some((p) => normalizeText(p) === normalizeText(m.place))) return false
  if (f.affiliations.length) {
    const own = m.affiliations.map(normalizeText)
    if (!f.affiliations.some((a) => own.includes(normalizeText(a)))) return false
  }
  if (f.grades.length && !f.grades.includes(gradeKey(m.grade))) return false
  return true
}

export function matchesQuery(text: string, tokens: string[]): boolean {
  return tokens.every((t) => text.includes(t))
}

export interface SearchResult {
  memoryIds: Id[]
  musicIds: Id[]
  groupIds: Id[]
}

/**
 * @param order 思い出の表示順（タイムラインの順）。結果はこの順に並ぶ。
 */
export function search(
  s: ArchiveSnapshot,
  index: SearchIndex,
  order: Id[],
  query: string,
  filters: SearchFilters,
): SearchResult {
  const tokens = tokenize(query)
  const byId = new Map(s.memories.map((m) => [m.id, m]))
  const memoryIds = order.filter((id) => {
    const m = byId.get(id)
    if (!m) return false
    if (tokens.length && !matchesQuery(index.memoryText.get(id) ?? '', tokens)) return false
    return matchesFilters(m, filters, index)
  })
  const musicIds = tokens.length
    ? s.music.filter((x) => matchesQuery(index.musicText.get(x.id) ?? '', tokens)).map((x) => x.id)
    : []
  const groupIds = tokens.length
    ? s.groups.filter((g) => matchesQuery(index.groupText.get(g.id) ?? '', tokens)).map((g) => g.id)
    : []
  return { memoryIds, musicIds, groupIds }
}

/** 絞り込みの選択肢（実際に使われている値だけ） */
export function filterOptions(s: ArchiveSnapshot) {
  const years = new Set<number>()
  for (const m of s.memories) for (const y of yearsOfInterval(dateInterval(m.date))) years.add(y)
  const uniq = (values: string[]) => {
    const seen = new Map<string, string>()
    for (const v of values) {
      const t = v.trim()
      if (t && !seen.has(normalizeText(t))) seen.set(normalizeText(t), t)
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b, 'ja'))
  }
  const grades = new Map<string, string>()
  for (const m of s.memories) if (m.grade) grades.set(gradeKey(m.grade), formatGrade(m.grade))
  return {
    years: [...years].sort((a, b) => a - b),
    artists: uniq(s.music.map((m) => m.artist)),
    places: uniq(s.memories.map((m) => m.place)),
    affiliations: uniq(s.memories.flatMap((m) => m.affiliations)),
    grades: [...grades.entries()].map(([key, label]) => ({ key, label })),
  }
}

/** URL のクエリ文字列 ⇔ 絞り込み条件 */
export function filtersToParams(query: string, f: SearchFilters): URLSearchParams {
  const p = new URLSearchParams()
  if (query) p.set('q', query)
  if (f.years.length) p.set('y', f.years.join(','))
  if (f.rangeFrom) p.set('from', `${f.rangeFrom.y}-${f.rangeFrom.m}`)
  if (f.rangeTo) p.set('to', `${f.rangeTo.y}-${f.rangeTo.m}`)
  if (f.seasons.length) p.set('s', f.seasons.join(','))
  for (const [key, values] of [
    ['music', f.musicIds],
    ['artist', f.artists],
    ['group', f.groupIds],
    ['place', f.places],
    ['aff', f.affiliations],
    ['grade', f.grades],
  ] as const) {
    for (const v of values) p.append(key, v)
  }
  return p
}

export function paramsToFilters(p: URLSearchParams): { query: string; filters: SearchFilters } {
  const ym = (v: string | null): YearMonth | null => {
    if (!v) return null
    const [y, m] = v.split('-').map(Number)
    return Number.isInteger(y) && Number.isInteger(m) && m >= 1 && m <= 12 ? { y, m } : null
  }
  const list = (v: string | null) => (v ? v.split(',').filter(Boolean) : [])
  const seasons = list(p.get('s')).filter((s): s is Season => ['spring', 'summer', 'autumn', 'winter'].includes(s))
  return {
    query: p.get('q') ?? '',
    filters: {
      years: list(p.get('y')).map(Number).filter(Number.isInteger),
      rangeFrom: ym(p.get('from')),
      rangeTo: ym(p.get('to')),
      seasons,
      musicIds: p.getAll('music'),
      artists: p.getAll('artist'),
      groupIds: p.getAll('group'),
      places: p.getAll('place'),
      affiliations: p.getAll('aff'),
      grades: p.getAll('grade'),
    },
  }
}
