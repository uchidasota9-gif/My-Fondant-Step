import type { ArchiveSnapshot } from './types'

/**
 * 参照先のない関連・前後関係・フォルダの項目を外す。
 * 同期の取り込みの途中などで一時的にそうなっても、表示が壊れないようにする（DB は変えない）。
 */
export function sanitizeSnapshot(s: ArchiveSnapshot): ArchiveSnapshot {
  const memories = new Set(s.memories.map((m) => m.id))
  const music = new Set(s.music.map((m) => m.id))
  const groups = new Set(s.groups.map((g) => g.id))
  const memoryMusic = s.memoryMusic.filter((l) => memories.has(l.memoryId) && music.has(l.musicId))
  const memoryGroups = s.memoryGroups.filter((l) => memories.has(l.memoryId) && groups.has(l.groupId))
  const relations = s.relations.filter((r) => memories.has(r.aId) && memories.has(r.bId))
  let foldersChanged = false
  const folders = s.folders.map((f) => {
    if (f.musicIds.every((id) => music.has(id))) return f
    foldersChanged = true
    return { ...f, musicIds: f.musicIds.filter((id) => music.has(id)) }
  })
  if (
    !foldersChanged &&
    memoryMusic.length === s.memoryMusic.length &&
    memoryGroups.length === s.memoryGroups.length &&
    relations.length === s.relations.length
  ) {
    return s
  }
  return { ...s, memoryMusic, memoryGroups, relations, folders }
}
