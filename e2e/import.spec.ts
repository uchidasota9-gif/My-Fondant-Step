import { expect, test } from '@playwright/test'
import { mockItunes, setDate } from './helpers.ts'

test('曲名の一覧を貼り付けて、iTunes で照合してからまとめて登録できる', async ({ page }) => {
  test.setTimeout(90_000)
  await mockItunes(page)
  await page.goto('#/songs')
  await page.getByRole('link', { name: 'まとめて登録' }).click()
  await page.getByRole('tab', { name: '曲名の一覧' }).click()
  await page.getByPlaceholder(/チェリー \/ スピッツ/).fill('1. チェリー / スピッツ\n2. 高嶺の花子さん / back number\n3. 知らない曲 / 誰か\n4. チェリー / スピッツ')
  await page.getByRole('button', { name: '読み込む' }).click()

  // 重複はまとめて3曲。1曲ずつ照合する
  const rows = page.locator('li[data-status]')
  await expect(rows).toHaveCount(3)
  await expect(page.getByText('照合が終わりました')).toBeVisible({ timeout: 60_000 })
  await expect(rows.nth(0)).toContainText('照合済み')
  await expect(rows.nth(0)).toContainText('インディゴ地平線')
  await expect(rows.nth(1)).toContainText('照合済み')
  await expect(rows.nth(2)).toContainText('見つからない')
  await expect(rows.nth(2)).toContainText('曲名・アーティストだけで登録します')

  await page.getByRole('button', { name: '3曲を登録' }).click()
  await expect(page.getByText('3曲を登録しました')).toBeVisible()
  await expect(page.getByRole('link', { name: /チェリー/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /知らない曲/ })).toBeVisible()

  // もう一度同じ一覧を読み込むと、すべて登録済み
  await page.getByRole('link', { name: 'まとめて登録' }).click()
  await page.getByRole('tab', { name: '曲名の一覧' }).click()
  await page.getByPlaceholder(/チェリー \/ スピッツ/).fill('チェリー / スピッツ\n知らない曲 / 誰か')
  await page.getByRole('button', { name: '読み込む' }).click()
  await expect(page.locator('li[data-status="existing"]')).toHaveCount(2)
  await expect(page.getByRole('button', { name: '0曲を登録' })).toBeDisabled()
})

test('YouTube のプレイリスト URL から読み込める（API キーは端末に保存、参照元を送る）', async ({ page }) => {
  test.setTimeout(90_000)
  await mockItunes(page)
  const ytRequests: { url: string; referer?: string }[] = []
  await page.route('https://www.googleapis.com/youtube/v3/**', async (route) => {
    const url = new URL(route.request().url())
    ytRequests.push({ url: url.toString(), referer: route.request().headers()['referer'] })
    const headers = { 'content-type': 'application/json', 'access-control-allow-origin': '*' }
    if (url.searchParams.get('key') !== 'AIzaTEST-key-0123456789abcdef') {
      return route.fulfill({ status: 400, headers, body: JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.' } }) })
    }
    if (url.pathname.endsWith('/playlists')) {
      return route.fulfill({ headers, body: JSON.stringify({ items: [{ snippet: { title: '青春のプレイリスト' } }] }) })
    }
    return route.fulfill({
      headers,
      body: JSON.stringify({
        items: [
          { snippet: { title: 'チェリー', videoOwnerChannelTitle: 'スピッツ - Topic', resourceId: { videoId: 'a' } } },
          { snippet: { title: 'back number - 高嶺の花子さん (Official Music Video)', videoOwnerChannelTitle: 'back number', resourceId: { videoId: 'b' } } },
          { snippet: { title: 'Deleted video', resourceId: { videoId: 'c' } } },
        ],
      }),
    })
  })

  await page.goto('#/songs/import')
  // API キーが未設定なら「読み込む」は押せない
  await page.getByPlaceholder('https://music.youtube.com/playlist?list=…').fill('https://music.youtube.com/playlist?list=PLabcdefghijk123&si=x')
  await expect(page.getByRole('button', { name: '読み込む' })).toBeDisabled()
  await expect(page.getByText('API キーの取得方法')).toBeVisible()
  await page.getByLabel('YouTube Data API キー').fill('AIzaTEST-key-0123456789abcdef')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByText(/API キー：設定済み/)).toBeVisible()

  await page.getByRole('button', { name: '読み込む' }).click()
  await expect(page.getByRole('heading', { name: '青春のプレイリスト' })).toBeVisible()
  await expect(page.getByText('削除・非公開の動画1件は除きました')).toBeVisible()
  const rows = page.locator('li[data-status]')
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(1)).toContainText('高嶺の花子さん')
  await expect(page.getByText('照合が終わりました')).toBeVisible({ timeout: 60_000 })
  await expect(rows.nth(0)).toContainText('照合済み')
  await expect(rows.nth(1)).toContainText('照合済み')
  // 参照元はサイトのオリジンだけ（ページの URL やハッシュは送らない）
  expect(ytRequests.length).toBeGreaterThanOrEqual(2)
  for (const r of ytRequests) expect(r.referer).toBe('http://localhost:4173/')

  // 候補を「照合しない」に変えることもできる
  await page.getByLabel('高嶺の花子さんの候補').selectOption('-1')
  await expect(rows.nth(1)).toContainText('曲名・アーティストだけで登録します')
  await page.getByRole('button', { name: '2曲を登録' }).click()
  await expect(page.getByText('2曲を登録しました')).toBeVisible()

  // API キーは設定画面でも確認・削除できる
  await page.goto('#/settings')
  await expect(page.getByText(/API キー：設定済み（…cdef）/)).toBeVisible()
})

test('英語・ローマ字表記の曲（YouTube Music の「Spitz - Topic」など）も、iTunes の別名で確かめて照合できる', async ({ page }) => {
  test.setTimeout(120_000)
  await mockItunes(page)
  await page.route('https://www.googleapis.com/youtube/v3/**', async (route) => {
    const url = new URL(route.request().url())
    const headers = { 'content-type': 'application/json', 'access-control-allow-origin': '*' }
    if (url.pathname.endsWith('/playlists')) return route.fulfill({ headers, body: JSON.stringify({ items: [{ snippet: { title: 'English names' } }] }) })
    return route.fulfill({
      headers,
      body: JSON.stringify({
        items: [
          { snippet: { title: 'Cherry', videoOwnerChannelTitle: 'Spitz - Topic', resourceId: { videoId: 'a' } } },
          { snippet: { title: 'Takane no Hanako-san', videoOwnerChannelTitle: 'back number - Topic', resourceId: { videoId: 'b' } } },
          { snippet: { title: 'Sakura', videoOwnerChannelTitle: 'Spitz - Topic', resourceId: { videoId: 'c' } } },
        ],
      }),
    })
  })
  await page.goto('#/songs/import')
  await page.getByLabel('YouTube Data API キー').fill('AIzaTEST-key-0123456789abcdef')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.getByPlaceholder('https://music.youtube.com/playlist?list=…').fill('https://music.youtube.com/playlist?list=PLabcdefghijk123')
  await page.getByRole('button', { name: '読み込む' }).click()
  await expect(page.getByText('照合が終わりました')).toBeVisible({ timeout: 90_000 })
  const rows = page.locator('li[data-status]')
  await expect(rows.nth(0)).toContainText('照合済み')
  await expect(rows.nth(0)).toContainText('インディゴ地平線')
  await expect(rows.nth(1)).toContainText('照合済み')
  await expect(rows.nth(1)).toContainText('アンコール')
  // そのアーティストにない曲名は、無関係な曲を選ばない
  await expect(rows.nth(2)).toContainText('見つからない')
  await page.getByRole('button', { name: '3曲を登録' }).click()
  await expect(page.getByText('3曲を登録しました')).toBeVisible()
  // 登録される名前は iTunes の日本語表記
  await expect(page.getByRole('link', { name: /チェリー/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /高嶺の花子さん/ })).toBeVisible()
})

test('思い出の日付・聴き始めた日に、曲のリリース日を一旦入れられる（保存するまで確定しない）', async ({ page }) => {
  await mockItunes(page)
  await page.goto('#/memory/new')
  await page.getByPlaceholder('例：入学式の帰り道').fill('リリースの頃')
  await setDate(page, { p: 'year', y: 2020 })
  await page.getByRole('button', { name: '曲を追加' }).click()
  const sheet = page.getByRole('dialog', { name: '曲を追加' })
  await sheet.getByLabel('曲名・アーティスト名で検索').fill('チェリー')
  await sheet.getByRole('button', { name: /チェリー/ }).click()

  // リリース日（日本時間の日付）を入力欄に入れる
  await page.getByRole('button', { name: 'チェリー（1996年4月10日）' }).click()
  await expect(page.getByText('リリース日を入れました')).toBeVisible()
  await expect(page.getByRole('group', { name: '日付の精度' }).getByRole('button', { name: '日付', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByLabel('日付の年')).toHaveValue('1996')
  // まだ保存していないので、タイムラインには何もない（アプリ内で移動しても、入力途中の内容は下書きに残る）
  await page.getByRole('navigation', { name: 'メイン' }).getByRole('link', { name: '年表' }).click()
  await expect(page.getByText('最初の思い出を記録しましょう')).toBeVisible()
  // 戻って続きから。必要なら直してから保存する
  await page.getByRole('link', { name: '思い出を記録する' }).first().click()
  await expect(page.getByText('チェリー', { exact: false }).first()).toBeAttached()
  await page.getByRole('button', { name: '続きから入力する' }).click()
  await setDate(page, { p: 'month', y: 1996, m: 5 })
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page.getByText('1996年5月').first()).toBeVisible()

  // 聴き始めた日にも入れられる
  await page.getByRole('link', { name: '編集' }).click()
  await page.getByRole('button', { name: '聴き始めた日を記録する' }).click()
  await page.getByRole('button', { name: 'リリース日を入れる' }).click()
  await expect(page.getByLabel('聴き始めた日の年')).toHaveValue('1996')
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page.getByRole('link', { name: /チェリー.*聴き始めた日：1996年4月10日/ })).toBeVisible()
})

test('手入力の曲にもリリース日を設定でき、日付の入力で使える', async ({ page }) => {
  await page.goto('#/songs')
  await page.getByRole('button', { name: '曲を登録' }).click()
  const sheet = page.getByRole('dialog', { name: '曲を登録' })
  await sheet.getByRole('tab', { name: '手入力' }).click()
  await sheet.getByLabel('曲名').fill('友達の曲')
  await sheet.getByRole('button', { name: 'この曲を登録して追加' }).click()
  await page.getByRole('button', { name: '編集' }).click()
  await page.getByLabel('リリース日').fill('2010-07-07')
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page.getByText('2010年')).toBeVisible()
  await page.getByRole('link', { name: 'この曲の思い出を記録する' }).click()
  await page.getByRole('button', { name: '友達の曲（2010年7月7日）' }).click()
  await expect(page.getByLabel('日付の月')).toHaveValue('7')
})
