import { expect, type Page } from '@playwright/test'

export type DateSpec =
  | { p: 'day'; y: number; m: number; d: number; approx?: boolean }
  | { p: 'month'; y: number; m: number; approx?: boolean }
  | { p: 'season'; y: number; s: '春' | '夏' | '秋' | '冬'; approx?: boolean }
  | { p: 'year'; y: number; approx?: boolean }

const PRECISION_LABEL = { day: '日付', month: '年月', season: '季節', year: '年' } as const

/** 日付入力（label は「日付」「開始」「終了」など） */
export async function setDate(page: Page, d: DateSpec, label = '日付', scope = page.locator('body')) {
  await scope.getByRole('group', { name: `${label}の精度` }).getByRole('button', { name: PRECISION_LABEL[d.p], exact: true }).click()
  await scope.getByLabel(`${label}の年`).selectOption(String(d.y))
  if (d.p === 'day' || d.p === 'month') await scope.getByLabel(`${label}の月`).selectOption(String(d.m))
  if (d.p === 'day') await scope.getByLabel(`${label}の日`).selectOption(String(d.d))
  if (d.p === 'season') await scope.getByRole('group', { name: `${label}の季節` }).getByRole('button', { name: d.s, exact: true }).click()
  if (d.approx) await scope.getByLabel('頃（はっきりしない）').first().check()
}

/**
 * 思い出の入力画面で曲を1曲追加する。
 * 登録済みならそれを使い、なければ手入力で登録する（検索 API には依存しない）。
 */
export async function addSong(page: Page, name = 'テストの曲') {
  await page.getByRole('button', { name: '曲を追加' }).click()
  const sheet = page.getByRole('dialog', { name: '曲を追加' })
  await sheet.getByRole('tab', { name: /登録済み/ }).click()
  const existing = sheet.getByRole('button', { name: new RegExp(`^${name}`) })
  if (await existing.count()) {
    // 負荷が高いと、操作の反映を待つ間に追加済みになっていることがある
    if (await existing.first().isDisabled()) await sheet.getByRole('button', { name: '閉じる' }).click()
    else await existing.first().click()
  } else {
    await sheet.getByRole('tab', { name: '手入力' }).click()
    await sheet.getByLabel('曲名').fill(name)
    await sheet.getByRole('button', { name: 'この曲を登録して追加' }).click()
  }
  await expect(sheet).toBeHidden()
}

/** 新しい思い出を記録する（追加画面の必須項目：タイトル・日付・曲） */
export async function createMemory(
  page: Page,
  opts: { title: string; date: DateSpec; end?: DateSpec; song?: string; body?: string },
): Promise<string> {
  await page.goto('#/memory/new')
  await expect(page.getByText('入力内容は自動で下書き保存されます。')).toBeVisible()
  await page.getByPlaceholder('例：入学式の帰り道').fill(opts.title)
  await setDate(page, opts.date)
  if (opts.end) {
    await page.getByLabel('期間にする（〜まで）').check()
    await setDate(page, opts.end, '終了')
  }
  await addSong(page, opts.song)
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page).toHaveURL(/#\/memory\/[0-9a-f-]{36}$/)
  const id = page.url().split('/').pop()!
  if (opts.body) {
    // 文章は保存後に「編集」で書く
    await page.getByRole('link', { name: '編集' }).click()
    await page.getByPlaceholder('そのとき何があったか、どんな気持ちだったか').fill(opts.body)
    await page.getByRole('button', { name: '保存する' }).click()
    await expect(page).toHaveURL(new RegExp(`#/memory/${id}$`))
  }
  return id
}

/** 表示順（タイムライン上の思い出のタイトル） */
export async function timelineTitles(page: Page): Promise<string[]> {
  await page.locator('[data-memory-id]').first().waitFor()
  return page.locator('[data-memory-id] [class*="cardTitle"]').allInnerTexts()
}

/** 表示順が期待どおりになるまで待って確認する（保存の反映は非同期のため） */
export async function expectOrder(page: Page, titles: string[]) {
  await expect.poll(() => timelineTitles(page), { timeout: 8000 }).toEqual(titles)
}

export const MOCK_TRACKS = [
  {
    kind: 'song',
    trackId: 1440747285,
    artistId: 74456960,
    trackName: 'チェリー',
    artistName: 'スピッツ',
    // iTunes が持っている英語・ローマ字の別名（本物の API は検索でこれにも一致する）
    trackAlias: 'Cherry',
    artistAlias: 'Spitz',
    collectionName: 'インディゴ地平線',
    artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/test/100x100bb.jpg',
    trackViewUrl: 'https://music.apple.com/jp/album/x?i=1440747285',
    releaseDate: '1996-04-10T07:00:00Z',
  },
  {
    kind: 'song',
    trackId: 1451577752,
    artistId: 377128826,
    trackName: '高嶺の花子さん',
    artistName: 'back number',
    trackAlias: 'Takane no Hanako-san',
    artistAlias: 'back number',
    collectionName: 'アンコール',
    artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/test2/100x100bb.jpg',
    trackViewUrl: 'https://music.apple.com/jp/album/y?i=1451577752',
    releaseDate: '2013-06-26T12:00:00Z',
  },
]

/** iTunes Search API をモックする（実際の API の回数制限に影響しないように） */
export async function mockItunes(page: Page, mode: 'ok' | 'fail' = 'ok') {
  await page.route('https://itunes.apple.com/search**', async (route) => {
    if (mode === 'fail') return route.fulfill({ status: 503, body: 'unavailable' })
    const url = new URL(route.request().url())
    if (url.searchParams.has('media')) {
      // 本物の API は media=music 付きの iPhone からの要求を musics:// に転送し、ブラウザでは失敗する
      return route.fulfill({ status: 301, headers: { location: `musics://${url.host}${url.pathname}${url.search}` } })
    }
    const term = url.searchParams.get('term') ?? ''
    // 本物と同じく、検索語のすべての語がどこかの欄（別名を含む）に含まれるものを返す
    const words = term.toLowerCase().split(/\s+/).filter(Boolean)
    const matches = (fields: string[]) => term === '*' || words.every((w) => fields.some((f) => f.toLowerCase().includes(w)))
    let results: object[]
    if (url.searchParams.get('entity') === 'musicArtist') {
      results = MOCK_TRACKS.filter((t) => matches([t.artistAlias])).map((t) => ({ wrapperType: 'artist', artistId: t.artistId, artistName: t.artistAlias }))
    } else if (url.searchParams.get('attribute') === 'songTerm') {
      results = MOCK_TRACKS.filter((t) => matches([t.trackName, t.trackAlias]))
    } else {
      results = MOCK_TRACKS.filter((t) => matches([t.trackName, t.artistName, t.trackAlias, t.artistAlias]))
    }
    await route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/javascript; charset=utf-8', 'access-control-allow-origin': '*' },
      body: JSON.stringify({ resultCount: results.length, results }),
    })
  })
  await page.route('https://*.mzstatic.com/**', (route) => route.abort())
}

/** ブラウザ内で JPEG 画像を作る */
export async function makeJpeg(page: Page, hue: number, width = 1600, height = 1200): Promise<Buffer> {
  const dataUrl = await page.evaluate(
    ([h, w, hh]) => {
      const c = document.createElement('canvas')
      c.width = w
      c.height = hh
      const g = c.getContext('2d')!
      g.fillStyle = `hsl(${h} 50% 60%)`
      g.fillRect(0, 0, w, hh)
      g.fillStyle = '#fff'
      g.fillRect(w / 4, hh / 4, w / 2, hh / 2)
      return c.toDataURL('image/jpeg', 0.9)
    },
    [hue, width, height] as const,
  )
  return Buffer.from(dataUrl.split(',')[1], 'base64')
}

/** タッチ操作でのドラッグ（離す前に確認できるよう、離す直前で止めるコールバック付き） */
export async function touchDrag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  opts: { steps?: number; beforeRelease?: () => Promise<void> } = {},
) {
  const client = await page.context().newCDPSession(page)
  const steps = opts.steps ?? 12
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y }] })
  for (let i = 1; i <= steps; i++) {
    const x = from.x + ((to.x - from.x) * i) / steps
    const y = from.y + ((to.y - from.y) * i) / steps
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] })
    await page.waitForTimeout(16)
  }
  await page.waitForTimeout(100)
  if (opts.beforeRelease) await opts.beforeRelease()
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await client.detach()
}

export async function center(page: Page, selector: string) {
  const box = await page.locator(selector).boundingBox()
  if (!box) throw new Error(`not visible: ${selector}`)
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}
