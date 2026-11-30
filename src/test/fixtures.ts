import { ArchiveDB } from '../db/db'
import { addPhoto, type MemoryInput, type ProcessedImage, saveGroup, saveMemory, saveMusic } from '../db/repo'

let dbCounter = 0
export function freshDb(): ArchiveDB {
  dbCounter++
  return new ArchiveDB(`test-${Date.now()}-${dbCounter}-${Math.random().toString(36).slice(2)}`)
}

/** テスト用の「画像」（中身は識別できるバイト列） */
export function fakeImage(seed: number, size = 2000): ProcessedImage {
  const full = new Uint8Array(size)
  const thumb = new Uint8Array(Math.max(10, size / 10))
  for (let i = 0; i < full.length; i++) full[i] = (seed * 31 + i) % 256
  for (let i = 0; i < thumb.length; i++) thumb[i] = (seed * 17 + i) % 256
  return { full: full.buffer, thumb: thumb.buffer, width: 2048, height: 1536 }
}

export function memoryInput(overrides: Partial<MemoryInput> = {}): MemoryInput {
  return {
    title: '入学式',
    body: '桜がきれいだった',
    date: { start: { p: 'day', y: 2024, m: 4, d: 12 } },
    grade: { stage: 'high', year: 1, label: '' },
    age: '15',
    affiliations: ['○○高校'],
    place: '体育館',
    situation: '',
    songs: [],
    groupIds: [],
    photoIds: [],
    coverPhotoId: null,
    ...overrides,
  }
}

/** 思い出・曲・グループ・写真・関連・前後関係がそろったデータを作る */
export async function seedArchive(db: ArchiveDB) {
  const songA = await saveMusic(db, {
    title: 'チェリー',
    artist: 'スピッツ',
    album: 'インディゴ地平線',
    source: 'itunes',
    itunesTrackId: 1440747285,
    artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/x/100x100bb.jpg',
    trackViewUrl: 'https://music.apple.com/jp/album/x',
    releaseDate: '1996-04-10T12:00:00Z',
  })
  const songB = await saveMusic(db, {
    title: '自作の歌',
    artist: '友人',
    album: '',
    source: 'manual',
    itunesTrackId: null,
    artworkUrl: null,
    trackViewUrl: null,
    releaseDate: null,
  })
  const groupId = await saveGroup(db, { name: '高校時代', description: '青春', date: null, frameMode: 'auto', photoIds: [] })

  const draftId = 'draft-1'
  const p1 = await addPhoto(db, 'draft', draftId, fakeImage(1))
  const p2 = await addPhoto(db, 'draft', draftId, fakeImage(2))
  const m1 = await saveMemory(
    db,
    memoryInput({
      songs: [
        { musicId: songA, listenedFrom: { start: { p: 'day', y: 2024, m: 4, d: 10 } } },
        { musicId: songB, listenedFrom: { start: { p: 'month', y: 2024, m: 4 } } },
      ],
      groupIds: [groupId],
      photoIds: [p1.id, p2.id],
      coverPhotoId: p2.id,
    }),
    { draftId },
  )
  const m2 = await saveMemory(
    db,
    memoryInput({
      title: '夏の終わり',
      date: { start: { p: 'season', y: 2024, s: 'summer', approx: true } },
      songs: [{ musicId: songA, listenedFrom: null }],
      groupIds: [groupId],
    }),
  )
  const m3 = await saveMemory(db, memoryInput({ title: 'あの冬', date: { start: { p: 'season', y: 2024, s: 'winter' } } }))
  await db.relations.put({ id: 'rel-1', aId: m2.id, bId: m3.id, type: 'before', createdAt: new Date().toISOString() })
  await db.settings.put({ key: 'seasonTheme', value: 'spring' })
  return { songA, songB, groupId, m1: m1.id, m2: m2.id, m3: m3.id, p1: p1.id, p2: p2.id }
}
