import { describe, expect, it } from 'vitest'
import { artworkAt, buildSearchUrl, isAppleMusicHost, parseArtistResponse, parseItunesResponse, safeUrl } from './songSearch'

describe('iTunes の検索結果', () => {
  it('曲だけを取り出し、URL を検証する', () => {
    const result = parseItunesResponse({
      resultCount: 3,
      results: [
        {
          kind: 'song',
          trackId: 1,
          trackName: 'チェリー',
          artistName: 'スピッツ',
          collectionName: 'インディゴ地平線',
          artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/a/100x100bb.jpg',
          trackViewUrl: 'https://music.apple.com/jp/album/x?i=1',
        },
        { kind: 'music-video', trackId: 2, trackName: 'MV', artistName: 'x' },
        { kind: 'song', trackId: 3, trackName: 'evil', artistName: 'x', artworkUrl100: 'javascript:alert(1)', trackViewUrl: 'http://evil.example/' },
        { broken: true },
      ],
    })
    expect(result.map((r) => r.trackId)).toEqual([1, 3])
    expect(result[0].artistId).toBeNull()
    expect(result[0].album).toBe('インディゴ地平線')
    expect(result[1].artworkUrl).toBeNull()
    expect(result[1].trackViewUrl).toBeNull()
  })

  it('アーティスト ID を取り出す。アーティスト検索の結果も読み取れる', () => {
    expect(parseItunesResponse({ results: [{ kind: 'song', trackId: 1, artistId: 1165017710, trackName: 'a', artistName: 'b' }] })[0].artistId).toBe(1165017710)
    expect(
      parseArtistResponse({
        results: [
          { wrapperType: 'artist', artistId: 1165017710, artistName: 'aimyon' },
          { wrapperType: 'artist', artistId: 1165017710, artistName: 'aimyon' },
          { broken: true },
        ],
      }),
    ).toEqual([{ artistId: 1165017710, name: 'aimyon' }])
  })

  it('ジャケットのサイズを変えられる', () => {
    expect(artworkAt('https://is1-ssl.mzstatic.com/image/thumb/a/b.jpg/100x100bb.jpg', 300)).toBe(
      'https://is1-ssl.mzstatic.com/image/thumb/a/b.jpg/300x300bb.jpg',
    )
    expect(safeUrl('https://evil.com/music.apple.com', isAppleMusicHost)).toBeNull()
  })
})

describe('検索 URL', () => {
  it('iPhone で musics:// に転送される media=music を付けない', () => {
    const url = new URL(buildSearchUrl('  スピッツ チェリー '))
    expect(url.origin + url.pathname).toBe('https://itunes.apple.com/search')
    expect(url.searchParams.get('term')).toBe('スピッツ チェリー')
    expect(url.searchParams.get('entity')).toBe('song')
    expect(url.searchParams.get('country')).toBe('JP')
    expect(url.searchParams.has('media')).toBe(false)
  })
})
