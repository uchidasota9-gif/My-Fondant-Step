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
  // 見つからない曲は、自分で検索し直すまで登録しない（ジャケットなしで登録する、はまだ出さない）
  await expect(rows.nth(2)).toContainText('「曲を検索する」で、曲名やアーティスト名を変えて探してください')
  await expect(rows.nth(2)).not.toContainText('曲名・アーティストだけで登録します')
  await expect(page.getByLabel('知らない曲を登録する')).toHaveCount(0)
  await expect(page.getByText('見つからない曲が1曲あります。')).toBeVisible()
  await expect(page.getByRole('button', { name: '2曲を登録' })).toBeVisible()

  // 自分で検索する。結果があるうちは、ジャケットなしでの登録は出さない
  await page.getByRole('button', { name: '知らない曲を検索する' }).click()
  const sheet = page.getByRole('dialog', { name: '曲を検索' })
  const term = sheet.getByLabel('曲名・アーティスト名で検索')
  await expect(term).toHaveValue('知らない曲 誰か')
  await expect(sheet.getByText('見つかりませんでした。')).toBeVisible()
  await term.fill('Cherry')
  await sheet.getByRole('button', { name: '検索', exact: true }).click()
  await expect(sheet.getByRole('list', { name: '検索結果' }).getByRole('button', { name: /チェリー/ })).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'この名前で登録する（ジャケットなし）' })).toHaveCount(0)
  // 検索しても見つからないときだけ、ジャケットなしで登録できる
  await term.fill('知らない曲')
  await sheet.getByRole('button', { name: '検索', exact: true }).click()
  await expect(sheet.getByText('見つかりませんでした。別の言葉で検索し直すか、ジャケットなしで登録できます。')).toBeVisible()
  await expect(sheet.getByLabel('曲名', { exact: true })).toHaveValue('知らない曲')
  await expect(sheet.getByLabel('アーティスト', { exact: true })).toHaveValue('誰か')
  await sheet.getByRole('button', { name: 'この名前で登録する（ジャケットなし）' }).click()
  await expect(sheet).toBeHidden()
  await expect(rows.nth(2)).toContainText('ジャケットなしで登録します：知らない曲／誰か')
  await expect(page.getByLabel('知らない曲を登録する')).toBeChecked()
  await expect(page.getByText('見つからない曲が')).toHaveCount(0)

  // 貼り付けた一覧は「貼り付けた一覧（M月D日）」というフォルダにまとまる（名前は変えられる）
  const folderName = page.getByLabel('フォルダの名前')
  await expect(page.getByLabel('まとめるフォルダ')).toHaveValue('new')
  await expect(folderName).toHaveValue(/^貼り付けた一覧（\d+月\d+日）$/)
  await folderName.fill('はじめての一覧')
  await page.getByRole('button', { name: '3曲を登録' }).click()
  await expect(page.getByText('3曲を登録し、フォルダ「はじめての一覧」に3曲をまとめました')).toBeVisible()
  // 登録後はフォルダの画面へ。一覧と同じ順番で入っている
  await expect(page.getByRole('heading', { name: 'はじめての一覧' })).toBeVisible()
  const songsInFolder = page.locator('ul li a[href*="#/songs/"] [class*="rowTitle"]')
  await expect(songsInFolder).toHaveText(['チェリー', '高嶺の花子さん', '知らない曲'])

  // 登録済みの曲を含む一覧を読み込むと、登録済みの曲は二重に登録せず、フォルダにだけ入れる
  await page.goto('#/songs/import')
  await page.getByRole('tab', { name: '曲名の一覧' }).click()
  await page.getByPlaceholder(/チェリー \/ スピッツ/).fill('知らない曲 / 誰か\nチェリー / スピッツ')
  await page.getByRole('button', { name: '読み込む' }).click()
  await expect(page.locator('li[data-status="existing"]')).toHaveCount(2)
  // 登録済みの曲も最初からチェックが付いていて、フォルダに入ることがわかる（アプリの曲を見せる）
  const existingCherry = page.locator('li[data-status="existing"]').filter({ hasText: 'チェリー' })
  await expect(page.getByLabel('チェリーをフォルダに入れる')).toBeChecked()
  await expect(existingCherry).toContainText('アプリに登録済みの曲です。二重に登録せず、フォルダにだけ入れます')
  await expect(existingCherry).toContainText('インディゴ地平線')
  await expect(page.getByText('フォルダに入れる曲：2曲（新しく登録 0曲・登録済み 2曲）')).toBeVisible()
  // チェックを外せば、その曲はフォルダに入れない
  await page.getByLabel('チェリーをフォルダに入れる').uncheck()
  await expect(existingCherry).toContainText('フォルダに入れません（アプリの曲はそのまま残ります）')
  await expect(page.getByText('フォルダに入れる曲：1曲（新しく登録 0曲・登録済み 1曲）')).toBeVisible()
  await page.getByLabel('チェリーをフォルダに入れる').check()
  // 同じフォルダを選び、すべて入っていれば押せない（押しても何も変わらないため）
  await page.getByLabel('まとめるフォルダ').selectOption({ label: '「はじめての一覧」に追加（3曲）' })
  await expect(page.getByRole('button', { name: 'すべてフォルダに入っています' })).toBeDisabled()
  // 新しいフォルダなら、登録済みの曲だけでまとめられる
  await page.getByLabel('まとめるフォルダ').selectOption('new')
  await folderName.fill('2曲だけ')
  await page.getByRole('button', { name: 'フォルダにまとめる' }).click()
  await expect(page.getByText('フォルダ「2曲だけ」に2曲をまとめました（新しく登録した曲はありません）')).toBeVisible()
  await expect(songsInFolder).toHaveText(['知らない曲', 'チェリー'])
  await page.goto('#/songs')
  await expect(page.getByRole('heading', { name: 'すべての曲（3）' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'フォルダ' }).getByRole('link')).toHaveCount(2)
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
  // フォルダの名前はプレイリストの名前
  await expect(page.getByLabel('フォルダの名前')).toHaveValue('青春のプレイリスト')
  await page.getByRole('button', { name: '2曲を登録' }).click()
  await expect(page.getByText('2曲を登録し、フォルダ「青春のプレイリスト」に2曲をまとめました')).toBeVisible()
  await expect(page.getByRole('heading', { name: '青春のプレイリスト' })).toBeVisible()
  await expect(page.getByText('2曲・YouTube のプレイリストから')).toBeVisible()

  // 同じプレイリストをもう一度読み込むと、同じフォルダに追加する設定になる
  await page.goto('#/songs/import')
  await page.getByPlaceholder('https://music.youtube.com/playlist?list=…').fill('https://youtube.com/playlist?list=PLabcdefghijk123')
  await page.getByRole('button', { name: '読み込む' }).click()
  await expect(page.locator('li[data-status="existing"]')).toHaveCount(2)
  await expect(page.getByLabel('まとめるフォルダ')).not.toHaveValue('new')
  await expect(page.getByLabel('フォルダの名前')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'すべてフォルダに入っています' })).toBeDisabled()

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
  // 見つからない曲は、検索し直して決めるまで登録しない
  await page.getByRole('button', { name: '2曲を登録' }).click()
  await expect(page.getByText('2曲を登録し、フォルダ「English names」に2曲をまとめました')).toBeVisible()
  // 登録される名前は iTunes の日本語表記
  await expect(page.getByRole('link', { name: /チェリー/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /高嶺の花子さん/ })).toBeVisible()
})

test('思い出の日付に、曲のリリース日を一旦入れられる（保存するまで確定しない）', async ({ page }) => {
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

test('見つからない曲は、自分で検索して選ぶか、見つからなければ名前を直してジャケットなしで登録できる', async ({ page }) => {
  test.setTimeout(90_000)
  await mockItunes(page)
  await page.goto('#/songs/import')
  await page.getByRole('tab', { name: '曲名の一覧' }).click()
  await page.getByPlaceholder(/チェリー \/ スピッツ/).fill('さくらんぼ / スピッツ\nなぞなぞ / 不明\n謎の曲 / 謎')
  await page.getByRole('button', { name: '読み込む' }).click()
  await expect(page.getByText('照合が終わりました')).toBeVisible({ timeout: 60_000 })
  const rows = page.locator('li[data-status]')
  await expect(rows.filter({ hasText: '見つからない' })).toHaveCount(3)
  await expect(page.getByText('見つからない曲が3曲あります。')).toBeVisible()
  await expect(page.getByRole('button', { name: 'フォルダにまとめる' })).toBeDisabled()

  // 検索語を変えて探し、結果から選ぶ
  await page.getByRole('button', { name: 'さくらんぼを検索する' }).click()
  const sheet = page.getByRole('dialog', { name: '曲を検索' })
  await sheet.getByLabel('曲名・アーティスト名で検索').fill('スピッツ')
  await sheet.getByRole('button', { name: '検索', exact: true }).click()
  await sheet.getByRole('list', { name: '検索結果' }).getByRole('button', { name: /チェリー/ }).click()
  await expect(sheet).toBeHidden()
  await expect(rows.nth(0)).toContainText('検索して選択')
  await expect(rows.nth(0)).toContainText('インディゴ地平線')
  await expect(page.getByLabel('さくらんぼを登録する')).toBeChecked()
  // 見つからなかった曲には「照合しない（曲名・アーティストで登録）」を出さない（候補が1つなら選ぶ欄も出さない）
  await expect(page.getByLabel('さくらんぼの候補')).toHaveCount(0)

  // 検索しても見つからなければ、名前を直してジャケットなしで登録する
  await page.getByRole('button', { name: 'なぞなぞを検索する' }).click()
  await expect(sheet.getByText('見つかりませんでした。')).toBeVisible()
  await sheet.getByLabel('曲名', { exact: true }).fill('なぞなぞ（ライブ）')
  await sheet.getByRole('button', { name: 'この名前で登録する（ジャケットなし）' }).click()
  await expect(rows.nth(1)).toContainText('ジャケットなし')
  await expect(rows.nth(1)).toContainText('ジャケットなしで登録します：なぞなぞ（ライブ）／不明')

  // 検索をやめた曲は、決めていないまま（登録しない）
  await page.getByRole('button', { name: '謎の曲を検索する' }).click()
  await sheet.getByRole('button', { name: '閉じる' }).click()
  await expect(rows.nth(2)).toContainText('見つからない')
  await expect(page.getByText('見つからない曲が1曲あります。')).toBeVisible()
  await expect(page.getByText('フォルダに入れる曲：2曲（新しく登録 2曲・登録済み 0曲）')).toBeVisible()

  await page.getByRole('button', { name: '2曲を登録' }).click()
  await expect(page.getByText(/^2曲を登録し、フォルダ「.+」に2曲をまとめました$/)).toBeVisible()
  const songsInFolder = page.locator('ul li a[href*="#/songs/"] [class*="rowTitle"]')
  await expect(songsInFolder).toHaveText(['チェリー', 'なぞなぞ（ライブ）'])
})
