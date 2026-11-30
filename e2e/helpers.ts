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

export async function createMemory(
  page: Page,
  opts: { title: string; date: DateSpec; body?: string; end?: DateSpec },
): Promise<string> {
  await page.goto('#/memory/new')
  await expect(page.getByText('入力内容は自動で下書き保存されます。')).toBeVisible()
  await page.getByPlaceholder('例：入学式の帰り道').fill(opts.title)
  await setDate(page, opts.date, opts.end ? '日付' : '日付')
  if (opts.end) {
    await page.getByLabel('期間にする（〜まで）').check()
    await setDate(page, opts.end, '終了')
  }
  if (opts.body) await page.getByPlaceholder('そのとき何があったか、どんな気持ちだったか').fill(opts.body)
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page).toHaveURL(/#\/memory\/[0-9a-f-]{36}$/)
  return page.url().split('/').pop()!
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
    trackName: 'チェリー',
    artistName: 'スピッツ',
    collectionName: 'インディゴ地平線',
    artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/test/100x100bb.jpg',
    trackViewUrl: 'https://music.apple.com/jp/album/x?i=1440747285',
    releaseDate: '1996-04-10T07:00:00Z',
  },
  {
    kind: 'song',
    trackId: 1451577752,
    trackName: '高嶺の花子さん',
    artistName: 'back number',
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
    const term = new URL(route.request().url()).searchParams.get('term') ?? ''
    const results = MOCK_TRACKS.filter((t) => `${t.trackName} ${t.artistName}`.includes(term) || term === '*')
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
