import { afterEach, describe, expect, it, vi } from 'vitest'
import { extractPlaylistId, fetchPlaylist, YouTubeError } from './youtube'

describe('プレイリスト ID の取り出し', () => {
  it('YouTube Music・YouTube の URL や ID から取り出す', () => {
    expect(extractPlaylistId('https://music.youtube.com/playlist?list=PLabcdefghijk123&si=xyz')).toBe('PLabcdefghijk123')
    expect(extractPlaylistId('https://www.youtube.com/watch?v=aaaa&list=OLAK5uy_abcdefghij')).toBe('OLAK5uy_abcdefghij')
    expect(extractPlaylistId('https://music.youtube.com/browse/VLPLabcdefghijk123')).toBe('PLabcdefghijk123')
    expect(extractPlaylistId('PLabcdefghijk123')).toBe('PLabcdefghijk123')
  })
  it('読み込めない種類や別のサイトは理由付きで拒否する', () => {
    expect(() => extractPlaylistId('https://music.youtube.com/playlist?list=LM')).toThrow(/高く評価/)
    expect(() => extractPlaylistId('https://example.com/playlist?list=PLabcdefghijk123')).toThrow(YouTubeError)
    expect(() => extractPlaylistId('')).toThrow(/URL/)
  })
})

describe('プレイリストの読み込み', () => {
  afterEach(() => vi.unstubAllGlobals())

  function stubFetch(handler: (url: URL, init?: RequestInit) => { status?: number; body: unknown }) {
    const calls: { url: URL; init?: RequestInit }[] = []
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = new URL(input)
      calls.push({ url, init })
      const { status = 200, body } = handler(url, init)
      return new Response(JSON.stringify(body), { status })
    })
    return calls
  }

  it('ページを順にたどって全曲を読み込み、参照元としてサイトのオリジンを送る', async () => {
    const calls = stubFetch((url) => {
      if (url.pathname.endsWith('/playlists')) return { body: { items: [{ snippet: { title: '夏のプレイリスト' } }] } }
      const page2 = url.searchParams.get('pageToken') === 'P2'
      return {
        body: {
          nextPageToken: page2 ? undefined : 'P2',
          items: [{ snippet: { title: page2 ? '曲B' : '曲A', videoOwnerChannelTitle: '歌手 - Topic', resourceId: { videoId: page2 ? 'b' : 'a' } } }],
        },
      }
    })
    const result = await fetchPlaylist('PLabcdefghijk123', ' key123 ')
    expect(result.title).toBe('夏のプレイリスト')
    expect(result.videos.map((v) => v.title)).toEqual(['曲A', '曲B'])
    expect(calls.every((c) => c.url.searchParams.get('key') === 'key123')).toBe(true)
    expect(calls.every((c) => c.init?.referrerPolicy === 'origin')).toBe(true)
  })

  it('エラーを分かりやすい理由に変える', async () => {
    stubFetch(() => ({ status: 400, body: { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', errors: [{ reason: 'badRequest' }] } } }))
    await expect(fetchPlaylist('PLabcdefghijk123', 'bad')).rejects.toMatchObject({ kind: 'keyInvalid' })
    stubFetch(() => ({ status: 403, body: { error: { code: 403, errors: [{ reason: 'playlistItemsNotAccessible' }] } } }))
    await expect(fetchPlaylist('PLabcdefghijk123', 'k')).rejects.toMatchObject({ kind: 'private' })
    stubFetch(() => ({ status: 403, body: { error: { code: 403, errors: [{ reason: 'quotaExceeded' }] } } }))
    await expect(fetchPlaylist('PLabcdefghijk123', 'k')).rejects.toMatchObject({ kind: 'quota' })
    await expect(fetchPlaylist('PLabcdefghijk123', '')).rejects.toMatchObject({ kind: 'noKey' })
  })
})
