import { describe, expect, it, vi } from 'vitest'
import { type ArtistCache, type MatchDeps, matchEntry } from './songMatch'
import type { ArtistHit, SongCandidate } from './songSearch'

// iTunes の実際の検索結果（2026年12月）をもとにした、小さな模擬データ
const AIMYON = 1165017710
const KING_GNU = 1258439196
const song = (trackId: number, title: string, artist: string, artistId: number, releaseDate = '2019-01-01T12:00:00Z'): SongCandidate => ({
  trackId,
  artistId,
  title,
  artist,
  album: '',
  artworkUrl: null,
  trackViewUrl: null,
  releaseDate,
})
const MARIGOLD = song(1402042897, 'マリーゴールド', 'あいみょん', AIMYON, '2018-07-18T12:00:00Z')
const MARIGOLD_INST = song(1402042899, 'マリーゴールド (Instrumental)', 'あいみょん', AIMYON, '2018-08-08T12:00:00Z')
const HIKARIMONO = song(1446781790, 'ひかりもの', 'あいみょん', AIMYON)
const HAKUJITSU = song(1450695739, '白日', 'King Gnu', KING_GNU, '2019-02-22T12:00:00Z')
const HAKUJITSU_LIVE = song(1772000001, '白日 (King Gnu Dome Tour THE GREATEST UNKNOWN at TOKYO DOME)', 'King Gnu', KING_GNU, '2024-10-04T12:00:00Z')
const OTHER_MARIGOLD = song(99, 'Marigold', 'Someone', 5)

function fakeDeps(over: Partial<{ songs: Record<string, SongCandidate[]>; artists: Record<string, ArtistHit[]>; titles: Record<string, SongCandidate[]> }>) {
  const deps = {
    searchSongs: vi.fn(async (term: string) => over.songs?.[term] ?? []),
    searchArtists: vi.fn(async (term: string) => over.artists?.[term] ?? []),
    searchSongTitles: vi.fn(async (term: string) => over.titles?.[term] ?? []),
  } satisfies MatchDeps
  return deps
}

describe('一斉登録の照合（iTunes への問い合わせ）', () => {
  it('文字で一致すれば、追加の問い合わせはしない', async () => {
    const deps = fakeDeps({ songs: { 'マリーゴールド あいみょん': [MARIGOLD_INST, MARIGOLD] } })
    const r = await matchEntry({ title: 'マリーゴールド', artist: 'あいみょん' }, deps, new Map())
    expect(r).toMatchObject({ best: MARIGOLD, quality: 'good' })
    expect(r.candidates[0]).toBe(MARIGOLD)
    expect(deps.searchArtists).not.toHaveBeenCalled()
    expect(deps.searchSongTitles).not.toHaveBeenCalled()
  })

  it('英語表記のアーティスト（Aimyon）は、iTunes のアーティスト ID で同じ人か確かめる。結果は使い回す', async () => {
    const deps = fakeDeps({
      songs: { 'マリーゴールド Aimyon': [MARIGOLD, MARIGOLD_INST], 'ひかりもの Aimyon': [HIKARIMONO] },
      artists: { Aimyon: [{ artistId: AIMYON, name: 'aimyon' }, { artistId: 1, name: 'Kazutoshi Sakurai' }] },
    })
    const cache: ArtistCache = new Map()
    expect(await matchEntry({ title: 'マリーゴールド', artist: 'Aimyon' }, deps, cache)).toMatchObject({ best: MARIGOLD, quality: 'good' })
    expect(await matchEntry({ title: 'ひかりもの', artist: 'Aimyon' }, deps, cache)).toMatchObject({ best: HIKARIMONO, quality: 'good' })
    expect(deps.searchArtists).toHaveBeenCalledTimes(1)
  })

  it('ローマ字の曲名（Hakujitsu）は、曲名だけの検索でそのアーティストの曲か確かめる', async () => {
    const deps = fakeDeps({
      songs: { 'Hakujitsu King Gnu': [HAKUJITSU_LIVE, HAKUJITSU] },
      titles: { Hakujitsu: [song(1, 'Hakujitsu', 'Someone', 7), HAKUJITSU, HAKUJITSU_LIVE] },
    })
    const r = await matchEntry({ title: 'Hakujitsu', artist: 'King Gnu' }, deps, new Map())
    // ライブ版より元の曲、ほかの人の同名曲は選ばない
    expect(r).toMatchObject({ best: HAKUJITSU, quality: 'good' })
  })

  it('アーティストも曲名もローマ字（Marigold / Aimyon）でも見つける', async () => {
    const deps = fakeDeps({
      songs: { 'Marigold Aimyon': [MARIGOLD, MARIGOLD_INST] },
      artists: { Aimyon: [{ artistId: AIMYON, name: 'aimyon' }] },
      titles: { Marigold: [OTHER_MARIGOLD, MARIGOLD, MARIGOLD_INST] },
    })
    expect(await matchEntry({ title: 'Marigold', artist: 'Aimyon' }, deps, new Map())).toMatchObject({ best: MARIGOLD, quality: 'good' })
  })

  it('ローマ字の別名が別の版（- replica -）にしかなければ、日本語の曲名で検索し直して元の曲を選ぶ', async () => {
    const VAUNDY = 1487570516
    const original = song(1510000001, '怪獣の花唄', 'Vaundy', VAUNDY, '2020-05-11T12:00:00Z')
    const replica = song(1710000001, '怪獣の花唄 - replica -', 'Vaundy', VAUNDY, '2023-11-15T12:00:00Z')
    const deps = fakeDeps({
      songs: { 'Kaijuu no Hanauta Vaundy': [song(5, '怪獣の花唄(カラオケ) [Originally Performed By Vaundy]', 'カラオケまねきねこ', 8)], '怪獣の花唄 Vaundy': [original, replica] },
      titles: { 'Kaijuu no Hanauta': [replica] },
    })
    // 1回目の検索で Vaundy の曲がなく、アーティスト名も英字なので ID を調べる
    deps.searchArtists.mockResolvedValue([{ artistId: VAUNDY, name: 'Vaundy' }])
    const r = await matchEntry({ title: 'Kaijuu no Hanauta', artist: 'Vaundy' }, deps, new Map())
    expect(r).toMatchObject({ best: original, quality: 'good' })
    expect(deps.searchSongs).toHaveBeenLastCalledWith('怪獣の花唄 Vaundy', undefined)
  })

  it('そのアーティストにない曲名（Sakura / Aimyon）は、無関係な曲を選ばず「見つからない」', async () => {
    const deps = fakeDeps({
      songs: { 'Sakura Aimyon': [HIKARIMONO] },
      artists: { Aimyon: [{ artistId: AIMYON, name: 'aimyon' }] },
      titles: { Sakura: [song(3, 'SAKURA', 'いきものがかり', 9)] },
    })
    const r = await matchEntry({ title: 'Sakura', artist: 'Aimyon' }, deps, new Map())
    expect(r.best).toBeNull()
    expect(r.quality).toBe('none')
  })

  it('名前の違うアーティストしか見つからなければ、ID では一致とみなさない', async () => {
    const deps = fakeDeps({
      songs: { 'マリーゴールド Someone Else': [MARIGOLD] },
      artists: { 'Someone Else': [{ artistId: AIMYON, name: 'aimyon' }] },
    })
    expect((await matchEntry({ title: 'マリーゴールド', artist: 'Someone Else' }, deps, new Map())).quality).toBe('uncertain')
  })

  it('日本語の曲名で合わないときは、曲名だけの検索はしない（無駄な問い合わせをしない）', async () => {
    const deps = fakeDeps({ songs: { '知らない曲 あいみょん': [HIKARIMONO] } })
    const r = await matchEntry({ title: '知らない曲', artist: 'あいみょん' }, deps, new Map())
    expect(r.quality).toBe('none')
    expect(deps.searchArtists).not.toHaveBeenCalled()
    expect(deps.searchSongTitles).not.toHaveBeenCalled()
  })
})
