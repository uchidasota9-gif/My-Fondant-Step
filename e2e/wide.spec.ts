import { expect, type Page, test } from '@playwright/test'
import { addSong, createMemory, setDate } from './helpers.ts'

/** PC（Windows の Chrome/Edge 相当）の画面：左にメニュー、中央に一覧、右に詳細 */
test.use({ viewport: { width: 1280, height: 640 }, isMobile: false, hasTouch: false })

const pane = (page: Page) => page.getByRole('region', { name: '詳細' })
const menu = (page: Page) => page.getByRole('navigation', { name: 'メイン' })
const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY))

/** カードを画面の中ほどに出してから押す（押したときに年表が動かないことを確かめるため） */
async function openCard(page: Page, title: string) {
  const card = page.locator('[data-memory-id]').filter({ hasText: title })
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const before = await scrollY(page)
  await card.getByRole('link').first().click()
  await expect(pane(page).getByRole('heading', { name: title })).toBeVisible()
  await page.waitForTimeout(300)
  return { card, before }
}

test('年表を見ながら右側で思い出を開ける（年表の位置は動かない）', async ({ page }) => {
  for (const [i, y] of [2012, 2014, 2016, 2018, 2020, 2022].entries()) await createMemory(page, { title: `記録${i + 1}`, date: { p: 'year', y } })
  await page.goto('./')
  await expect(menu(page).getByRole('link', { name: '年表' })).toHaveAttribute('aria-current', 'page')
  await expect(pane(page)).toContainText('年表の思い出を選ぶと、ここに表示されます。')

  const first = await openCard(page, '記録4')
  expect(first.before).toBeGreaterThan(150)
  expect(await scrollY(page)).toBe(first.before)
  await expect(first.card.getByRole('link').first()).toHaveAttribute('aria-current', 'page')
  // 一覧から開いたときは、右側に「戻る」を出さない（一覧は左に見えている）
  await expect(pane(page).getByRole('button', { name: '戻る', exact: true })).toHaveCount(0)

  const second = await openCard(page, '記録5')
  expect(await scrollY(page)).toBe(second.before)
  await expect(second.card.getByRole('link').first()).toHaveAttribute('aria-current', 'page')
  await expect(first.card.getByRole('link').first()).not.toHaveAttribute('aria-current', 'page')

  // 左の「年へ移動」：年表だけが動き、右側の詳細は開いたまま
  await page.getByRole('navigation', { name: '年へ移動' }).getByRole('button', { name: /^2016/ }).click()
  await expect.poll(() => page.locator('#year-2016').evaluate((el) => el.getBoundingClientRect().top)).toBeLessThan(140)
  await expect(pane(page).getByRole('heading', { name: '記録5' })).toBeVisible()

  // 設定は一覧と詳細の場所を使って広く表示する
  await page.getByRole('link', { name: '設定' }).click()
  await expect(page.getByRole('heading', { name: '設定' })).toBeVisible()
  await expect(pane(page)).toHaveCount(0)
})

test('右側で別の画面から移ってきたときだけ「戻る」を出す', async ({ page }) => {
  await createMemory(page, { title: '曲から開く記録', date: { p: 'year', y: 2015 }, song: '戻るの確認の曲' })
  await page.goto('./')
  await menu(page).getByRole('link', { name: '曲' }).click()
  await page.getByRole('main').locator('a[href*="#/songs/"]').filter({ hasText: '戻るの確認の曲' }).click()
  await expect(page).toHaveURL(/#\/songs\/[^/]+$/)
  const songUrl = page.url()
  await expect(pane(page).getByRole('button', { name: '戻る', exact: true })).toHaveCount(0)

  // 曲の詳細 → 思い出（右側の中での移動）
  await pane(page).locator('a[href*="#/memory/"]').filter({ hasText: '曲から開く記録' }).first().click()
  await expect(pane(page).getByRole('heading', { name: '曲から開く記録' })).toBeVisible()
  const back = pane(page).getByRole('button', { name: '戻る', exact: true })
  await expect(back).toBeVisible()

  // 編集して保存したあとも、「戻る」で曲の詳細へ戻る（同じ思い出の画面は飛ばす）
  await pane(page).getByRole('link', { name: '編集' }).click()
  await page.getByPlaceholder('そのとき何があったか、どんな気持ちだったか').fill('右側で編集した')
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(pane(page).getByText('右側で編集した')).toBeVisible()
  await back.click()
  await expect(page).toHaveURL(songUrl)
  await expect(pane(page).getByRole('button', { name: '戻る', exact: true })).toHaveCount(0)

  // 曲の一覧を出したまま思い出を開き、「タイムラインで見る」で中央を年表に切り替える
  await pane(page).locator('a[href*="#/memory/"]').filter({ hasText: '曲から開く記録' }).first().click()
  await pane(page).getByRole('link', { name: 'タイムラインで見る' }).click()
  await expect(menu(page).getByRole('link', { name: '年表' })).toHaveAttribute('aria-current', 'page')
  const card = page.locator('[data-memory-id]').filter({ hasText: '曲から開く記録' })
  await expect(card.getByRole('link').first()).toHaveAttribute('aria-current', 'page')
  await expect(pane(page).getByRole('heading', { name: '曲から開く記録' })).toBeVisible()
})

test('左の「記録する」で右側に入力画面を出し、保存すると年表で選ばれる', async ({ page }) => {
  await createMemory(page, { title: '最初の記録', date: { p: 'year', y: 2015 } })
  await page.goto('./')
  await page.getByRole('link', { name: '記録する', exact: true }).click()
  await expect(pane(page).getByText('入力内容は自動で下書き保存されます。')).toBeVisible()
  // 入力中も年表は見えたまま。入力画面には取り消し用の「戻る」がある
  await expect(page.locator('[data-memory-id]')).toHaveCount(1)
  await expect(pane(page).getByRole('button', { name: '戻る', exact: true })).toBeVisible()
  await page.getByPlaceholder('例：入学式の帰り道').fill('右側で記録')
  await setDate(page, { p: 'year', y: 2016 })
  await addSong(page)
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(pane(page).getByRole('heading', { name: '右側で記録' })).toBeVisible()
  const card = page.locator('[data-memory-id]').filter({ hasText: '右側で記録' })
  await expect(card.getByRole('link').first()).toHaveAttribute('aria-current', 'page')
})

test('幅を狭めると、これまでのスマホの画面になる', async ({ page }) => {
  await createMemory(page, { title: '幅の確認', date: { p: 'year', y: 2015 } })
  await expect(pane(page).getByRole('heading', { name: '幅の確認' })).toBeVisible()
  await expect(page.getByRole('complementary')).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(pane(page)).toHaveCount(0)
  await expect(page.getByRole('complementary')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '幅の確認' })).toBeVisible()
  await expect(page.getByRole('button', { name: '戻る', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: '思い出を記録する' })).toBeVisible()
  // 広げると元に戻る（同じ URL のまま）
  await page.setViewportSize({ width: 1280, height: 640 })
  await expect(pane(page).getByRole('heading', { name: '幅の確認' })).toBeVisible()
  await expect(page.locator('[data-memory-id]')).toHaveCount(1)
})

test('検索し直しても、強調表示を変えても、右側の詳細は開いたまま', async ({ page }) => {
  const id = await createMemory(page, { title: '海辺の夕方', date: { p: 'day', y: 2023, m: 8, d: 1 } })
  await createMemory(page, { title: '海の帰り道', date: { p: 'day', y: 2023, m: 8, d: 2 } })
  await createMemory(page, { title: '山の朝', date: { p: 'day', y: 2023, m: 9, d: 1 } })
  await page.goto(`#/memory/${id}/edit`)
  await page.getByPlaceholder('新しいグループ名（例：高校時代）').fill('夏の海')
  await page.getByRole('button', { name: '作成して追加' }).click()
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(pane(page).getByRole('link', { name: '夏の海' })).toBeVisible()

  // 検索：結果を右側に開いたまま、検索語を変えられる
  await page.goto('./')
  await menu(page).getByRole('link', { name: '検索' }).click()
  const box = page.getByRole('searchbox', { name: '検索語' })
  const results = page.getByRole('main')
  await box.fill('海')
  await results.getByRole('link', { name: /海辺の夕方/ }).click()
  await expect(pane(page).getByRole('heading', { name: '海辺の夕方' })).toBeVisible()
  await box.fill('海の帰')
  await expect(results.getByRole('link', { name: /海の帰り道/ })).toBeVisible()
  await expect(results.getByRole('link', { name: /海辺の夕方/ })).toHaveCount(0)
  await expect(box).toHaveValue('海の帰')
  await expect(pane(page).getByRole('heading', { name: '海辺の夕方' })).toBeVisible()

  // グループの「タイムラインで見る」：グループを右側に開いたまま、中央に強調表示の年表を出す
  await menu(page).getByRole('link', { name: 'グループ' }).click()
  await results.getByRole('link', { name: /夏の海/ }).click()
  await pane(page).getByRole('link', { name: 'タイムラインで見る' }).click()
  await expect(page.getByText('1件を強調表示')).toBeVisible()
  await expect(menu(page).getByRole('link', { name: '年表' })).toHaveAttribute('aria-current', 'page')
  await expect(pane(page).getByRole('heading', { name: '夏の海' })).toBeVisible()
  // 強調表示をやめても、右側のグループは開いたまま
  await page.getByRole('button', { name: '強調表示をやめる' }).click()
  await expect(page.getByText('1件を強調表示')).toHaveCount(0)
  await expect(page.locator('[data-memory-id][data-dimmed]')).toHaveCount(0)
  await expect(pane(page).getByRole('heading', { name: '夏の海' })).toBeVisible()
})

test('本番ビルド（CSP 有効）で、PC の画面の各画面を開いてもエラーが出ない', async ({ page }) => {
  const errors: string[] = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(e.message))
  const id = await createMemory(page, { title: '確認用', date: { p: 'year', y: 2021 }, song: '確認の歌' })
  await page.goto('#/songs')
  const songHref = await page.getByRole('main').locator('a[href*="#/songs/"]').filter({ hasText: '確認の歌' }).getAttribute('href')
  const screens = ['./', `#/memory/${id}`, `#/memory/${id}/edit`, '#/memory/new', '#/memory/nope', '#/songs', songHref!, '#/songs/folders/nope']
  for (const hash of [...screens, '#/songs/import', '#/groups', '#/groups/new', '#/search', '#/settings', '#/nowhere']) {
    await page.goto(hash)
    await page.waitForTimeout(300)
  }
  await expect(page.getByText('このページは見つかりません。')).toBeVisible()
  expect(errors).toEqual([])
})

test('入力の途中でウィンドウの幅が変わっても、入力画面は作り直されず内容が残る', async ({ page }) => {
  await createMemory(page, { title: '最初の記録', date: { p: 'year', y: 2015 } })
  await page.goto('./')
  await page.getByRole('link', { name: '記録する', exact: true }).click()
  const title = page.getByPlaceholder('例：入学式の帰り道')
  await title.fill('幅を変えても残る')
  // スマホと同じ画面に切り替わっても、そのまま（「続きから」の確認も出ない）
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('complementary')).toHaveCount(0)
  await expect(title).toHaveValue('幅を変えても残る')
  await expect(page.getByText('入力内容が残っています')).toHaveCount(0)
  // PC の画面に戻しても、右側にそのまま
  await page.setViewportSize({ width: 1280, height: 640 })
  await expect(pane(page).getByPlaceholder('例：入学式の帰り道')).toHaveValue('幅を変えても残る')
  await expect(page.getByText('入力内容が残っています')).toHaveCount(0)
})
