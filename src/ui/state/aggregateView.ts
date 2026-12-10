/**
 * 記録のまとまりの見せ方（最近削除した記録・以前の内容の画面で使う）。
 */
import { type Aggregate, parseAggKey } from '../../db/aggregates'
import { KEEP_DAYS, type TrashEntry } from '../../db/trash'
import { formatFuzzyDate } from '../../domain/fuzzyDate'
import { stableStringify } from '../../domain/hash'
import type { Archive } from './archive'

const DAY = 86_400_000

/**
 * 残りの日数。画面を開いたあとに入った記録（now より新しい）や、時計のずれがあっても、
 * 残す日数（30日）より多くは出さない
 */
export function daysLeft(iso: string, now: number): number {
  return Math.min(KEEP_DAYS, Math.max(0, Math.ceil((Date.parse(iso) + KEEP_DAYS * DAY - now) / DAY)))
}

/** 記録を開く画面 */
export function pathOfKey(key: string): string | null {
  const parsed = parseAggKey(key)
  if (!parsed) return null
  switch (parsed.kind) {
    case 'm':
      return `/memory/${parsed.id}`
    case 's':
      return `/songs/${parsed.id}`
    case 'g':
      return `/groups/${parsed.id}`
    case 'f':
      return `/songs/folders/${parsed.id}`
    default:
      return null
  }
}

/** 戻せない理由（同じ記録・同じ曲がすでにある） */
export function blockedReason(entry: TrashEntry, archive: Archive): string | null {
  const id = parseAggKey(entry.key)?.id ?? ''
  switch (entry.data.kind) {
    case 'm':
      return archive.memoryById.has(id) ? 'この思い出はすでにあるため、戻せません。' : null
    case 's': {
      if (archive.musicById.has(id)) return 'この曲はすでにあるため、戻せません。'
      const track = entry.data.music.itunesTrackId
      return track !== null && archive.snapshot.music.some((m) => m.itunesTrackId === track)
        ? '同じ曲がすでに登録されているため、戻せません。'
        : null
    }
    case 'g':
      return archive.groupById.has(id) ? 'このグループはすでにあるため、戻せません。' : null
    case 'f':
      return archive.snapshot.folders.some((x) => x.id === id) ? 'このフォルダはすでにあるため、戻せません。' : null
    default:
      return null
  }
}

function excerpt(text: string, length = 120): string {
  const t = text.trim()
  return t.length > length ? `${t.slice(0, length)}…` : t
}

/** 内容の一覧（以前の内容で、どんな内容かを見せる） */
export function describeAggregate(agg: Aggregate, archive: Archive | null): [string, string][] {
  const songTitle = (id: string) => archive?.musicById.get(id)?.title ?? '（削除された曲）'
  const groupName = (id: string) => archive?.groupById.get(id)?.name ?? '（削除されたグループ）'
  switch (agg.kind) {
    case 'm': {
      const m = agg.memory
      const rows: [string, string][] = [
        ['日付', formatFuzzyDate(m.date)],
        ['タイトル', m.title],
      ]
      if (m.body.trim()) rows.push(['文章', excerpt(m.body)])
      if (agg.songs.length) rows.push(['曲', agg.songs.map((l) => songTitle(l.musicId)).join('、')])
      if (agg.groups.length) rows.push(['グループ', agg.groups.map((l) => groupName(l.groupId)).join('、')])
      if (agg.photos.length) rows.push(['写真', `${agg.photos.length}枚`])
      return rows
    }
    case 's': {
      const rows: [string, string][] = [['曲名', agg.music.title]]
      if (agg.music.artist) rows.push(['アーティスト', agg.music.artist])
      if (agg.music.album) rows.push(['アルバム', agg.music.album])
      if (agg.photos.length) rows.push(['画像', `${agg.photos.length}枚`])
      return rows
    }
    case 'g': {
      const rows: [string, string][] = [['グループ名', agg.group.name]]
      if (agg.group.description.trim()) rows.push(['説明', excerpt(agg.group.description)])
      if (agg.group.date) rows.push(['期間', formatFuzzyDate(agg.group.date)])
      if (agg.photos.length) rows.push(['写真', `${agg.photos.length}枚`])
      return rows
    }
    case 'f':
      return [
        ['フォルダ名', agg.folder.name],
        ['曲', `${agg.folder.musicIds.length}曲`],
      ]
    default:
      return []
  }
}

/** 2つの内容で違う項目の名前 */
export function changedFields(a: Aggregate, b: Aggregate): string[] {
  const same = (x: unknown, y: unknown) => stableStringify(x) === stableStringify(y)
  const out: string[] = []
  const check = (label: string, x: unknown, y: unknown) => {
    if (!same(x, y)) out.push(label)
  }
  const photoIds = (agg: { photos: { id: string }[] }) => agg.photos.map((p) => p.id)
  if (a.kind === 'm' && b.kind === 'm') {
    const [x, y] = [a.memory, b.memory]
    check('タイトル', x.title, y.title)
    check('日付', x.date, y.date)
    check('文章', x.body, y.body)
    check('学年・年齢・所属・場所', [x.grade, x.age, x.affiliations, x.place], [y.grade, y.age, y.affiliations, y.place])
    check(
      '曲',
      a.songs.map((l) => l.musicId),
      b.songs.map((l) => l.musicId),
    )
    check(
      'グループ',
      a.groups.map((l) => l.groupId).sort(),
      b.groups.map((l) => l.groupId).sort(),
    )
    check('写真', [photoIds(a), x.coverPhotoId], [photoIds(b), y.coverPhotoId])
    check('年表での位置', x.placement, y.placement)
  } else if (a.kind === 's' && b.kind === 's') {
    check('曲名', a.music.title, b.music.title)
    check('アーティスト', a.music.artist, b.music.artist)
    check('アルバム', a.music.album, b.music.album)
    check('リリース日', a.music.releaseDate, b.music.releaseDate)
    check('画像', photoIds(a), photoIds(b))
  } else if (a.kind === 'g' && b.kind === 'g') {
    check('グループ名', a.group.name, b.group.name)
    check('説明', a.group.description, b.group.description)
    check('期間', a.group.date, b.group.date)
    check('タイムラインでの表示', a.group.frameMode, b.group.frameMode)
    check('写真', [photoIds(a), a.group.coverPhotoId], [photoIds(b), b.group.coverPhotoId])
  } else if (a.kind === 'f' && b.kind === 'f') {
    check('フォルダ名', a.folder.name, b.folder.name)
    check('曲', a.folder.musicIds, b.folder.musicIds)
  }
  return out
}
