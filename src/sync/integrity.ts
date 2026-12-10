/**
 * 取り込んだあとの整え（どの端末でも、同じ記録からは同じ結果になる決まった処理）。
 *
 * - 同じ iTunes の曲が2つになったら、先に登録された方にまとめる
 *   （関連・フォルダの参照を付け替え、もう一方は「まとめた先」を記した削除の印にする。写真は残す側になければ移す）
 * - 削除された曲・グループへの関連、削除された曲のフォルダ内の項目を外す（まとめた曲は、まとめた先に付け替える）
 * - 削除された思い出との前後関係を外す
 * - 代表写真が見つからなければ、指定を外す（先頭の写真になる）
 *
 * 取り込みの途中（写真の取得待ちなど）で、まだこの端末にないまとまりは「これから来る」ものとして扱い、
 * それへの参照は外さない。
 */
import {
  type Aggregate,
  aggKey,
  aggregateKey,
  type GroupAgg,
  hashAggregate,
  type MemoryAgg,
  type MusicAgg,
  normalizeAggregate,
  parseAggKey,
} from '../db/aggregates'

export interface IntegrityInput {
  /** この端末のいまのまとまり */
  local: Map<string, Aggregate>
  /** まだこの端末にないが、これから取り込むまとまりのキー */
  pending: Set<string>
  /** 削除の印に記された「まとめた先」（曲のキー → まとめた先の曲のキー） */
  into: Map<string, string>
}

export interface IntegrityRemoval {
  key: string
  /** まとめた先（重複していた曲） */
  into?: string
  /** 最近削除した記録に残すか（まとめた曲の写真が、まとめた先に移せなかったとき） */
  keepInTrash: boolean
}

export interface IntegrityResult {
  /** 内容を変えるまとまり（変えたあとの内容） */
  puts: Aggregate[]
  /** 削除の印にするまとまり */
  removes: IntegrityRemoval[]
}

const MAX_HOPS = 20

function byCreatedThenId(a: MusicAgg, b: MusicAgg): number {
  const x = a.music.createdAt
  const y = b.music.createdAt
  if (x !== y) return x < y ? -1 : 1
  return a.music.id < b.music.id ? -1 : a.music.id > b.music.id ? 1 : 0
}

/** 重複している曲（同じ iTunes の曲）：まとめられる曲の ID → 残す曲の ID */
export function findTwins(local: Map<string, Aggregate>): Map<string, string> {
  const byTrack = new Map<number, MusicAgg[]>()
  for (const agg of local.values()) {
    if (agg.kind !== 's' || agg.music.itunesTrackId === null) continue
    const list = byTrack.get(agg.music.itunesTrackId)
    if (list) list.push(agg)
    else byTrack.set(agg.music.itunesTrackId, [agg])
  }
  const twins = new Map<string, string>()
  for (const list of byTrack.values()) {
    if (list.length < 2) continue
    const [survivor, ...losers] = [...list].sort(byCreatedThenId)
    for (const loser of losers) twins.set(loser.music.id, survivor.music.id)
  }
  return twins
}

export function checkIntegrity({ local, pending, into }: IntegrityInput): IntegrityResult {
  const twins = findTwins(local)
  const exists = (key: string) => local.has(key) || pending.has(key)

  /** 曲の参照先：まとめた先をたどる。見つからなければ null */
  const resolveMusic = (id: string): string | null => {
    let current = id
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      const twin = twins.get(current)
      if (twin) {
        current = twin
        continue
      }
      if (exists(aggKey('s', current))) return current
      const next = into.get(aggKey('s', current))
      const parsed = next ? parseAggKey(next) : null
      if (!parsed || parsed.kind !== 's') return null
      current = parsed.id
    }
    return null
  }

  const puts = new Map<string, Aggregate>()
  const removes: IntegrityRemoval[] = []

  // 重複していた曲：写真を残す側に移す（残す側に写真がなければ）
  const survivorPhotosFrom = new Map<string, MusicAgg>()
  for (const [loserId, survivorId] of twins) {
    const loser = local.get(aggKey('s', loserId)) as MusicAgg
    const survivor = local.get(aggKey('s', survivorId)) as MusicAgg
    const carried = survivor.photos.length === 0 && loser.photos.length > 0 && !survivorPhotosFrom.has(survivorId)
    if (carried) survivorPhotosFrom.set(survivorId, loser)
    removes.push({ key: aggKey('s', loserId), into: aggKey('s', survivorId), keepInTrash: loser.photos.length > 0 && !carried })
  }

  for (const [key, agg] of local) {
    let next: Aggregate = agg
    switch (agg.kind) {
      case 'm':
        next = fixMemory(agg, resolveMusic, (id) => exists(aggKey('g', id)))
        break
      case 's': {
        if (twins.has(agg.music.id)) continue
        const donor = survivorPhotosFrom.get(agg.music.id)
        if (donor) next = normalizeAggregate({ ...agg, photos: donor.photos.map((p) => ({ ...p })) })
        break
      }
      case 'g':
        next = fixCover(agg)
        break
      case 'f': {
        const seen = new Set<string>()
        const musicIds: string[] = []
        for (const id of agg.folder.musicIds) {
          const resolved = resolveMusic(id)
          if (resolved === null || seen.has(resolved)) continue
          seen.add(resolved)
          musicIds.push(resolved)
        }
        if (musicIds.length !== agg.folder.musicIds.length || musicIds.some((id, i) => id !== agg.folder.musicIds[i])) {
          next = { ...agg, folder: { ...agg.folder, musicIds } }
        }
        break
      }
      case 'r': {
        const { aId, bId } = agg.relation
        if (aId === bId || !exists(aggKey('m', aId)) || !exists(aggKey('m', bId))) {
          removes.push({ key, keepInTrash: false })
        }
        continue
      }
    }
    if (next !== agg && hashAggregate(next) !== hashAggregate(agg)) puts.set(aggregateKey(next), next)
  }
  return { puts: [...puts.values()], removes }
}

function fixCover<T extends MemoryAgg | GroupAgg>(agg: T): T {
  const target = agg.kind === 'm' ? agg.memory : agg.group
  const cover = target.coverPhotoId
  if (cover === null || agg.photos.some((p) => p.id === cover)) return agg
  return agg.kind === 'm'
    ? ({ ...agg, memory: { ...agg.memory, coverPhotoId: null } } as T)
    : ({ ...agg, group: { ...agg.group, coverPhotoId: null } } as T)
}

function fixMemory(
  agg: MemoryAgg,
  resolveMusic: (id: string) => string | null,
  groupExists: (id: string) => boolean,
): MemoryAgg {
  let changed = false
  const seenMusic = new Set<string>()
  const songs: MemoryAgg['songs'] = []
  for (const link of agg.songs) {
    const resolved = resolveMusic(link.musicId)
    if (resolved === null || seenMusic.has(resolved)) {
      changed = true
      continue
    }
    seenMusic.add(resolved)
    if (resolved !== link.musicId) changed = true
    songs.push(resolved === link.musicId ? link : { ...link, musicId: resolved })
  }
  const seenGroups = new Set<string>()
  const groups = agg.groups.filter((l) => {
    if (!groupExists(l.groupId) || seenGroups.has(l.groupId)) return false
    seenGroups.add(l.groupId)
    return true
  })
  if (groups.length !== agg.groups.length) changed = true
  const fixed: MemoryAgg = changed
    ? normalizeAggregate({ ...agg, songs: songs.map((l, order) => (l.order === order ? l : { ...l, order })), groups })
    : agg
  return fixCover(fixed)
}
