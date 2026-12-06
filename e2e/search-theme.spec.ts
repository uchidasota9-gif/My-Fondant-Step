import { expect, test } from '@playwright/test'
import { createMemory, mockItunes } from './helpers.ts'

test('全文検索と複数の絞り込みを併用でき、結果から詳細へ移動できる', async ({ page }) => {
  await mockItunes(page)
  await createMemory(page, { title: '桜の入学式', date: { p: 'day', y: 2015, m: 4, d: 8 }, body: 'ブラスバンドの演奏があった' })
  // 曲を関連付け
  await page.getByRole('button', { name: '追加' }).first().click()
  const sheet = page.getByRole('dialog', { name: '曲を追加' })
  await sheet.getByLabel('曲名・アーティスト名で検索').fill('チェリー')
  await sheet.getByRole('button', { name: /チェリー/ }).click()
  await createMemory(page, { title: '夏の合宿', date: { p: 'month', y: 2015, m: 8 } })
  await createMemory(page, { title: '桜の季節にもう一度', date: { p: 'season', y: 2020, s: '春' } })

  await page.goto('#/search')
  await page.getByLabel('検索語').fill('桜')
  await expect(page.getByText('思い出 2件')).toBeVisible()
  // 年で絞り込み
  await page.getByRole('button', { name: '絞り込み' }).click()
  await page.getByRole('button', { name: '2015', exact: true }).click()
  await expect(page.getByText('思い出 1件')).toBeVisible()
  // 曲名・アーティストでも見つかる（表記の揺れも吸収）
  await page.getByLabel('検索語').fill('すぴっつ')
  await expect(page.getByText('思い出 1件')).toBeVisible()
  await expect(page.getByText('曲 1件')).toBeVisible()
  // 季節で絞り込み（2015年の夏）
  await page.getByLabel('検索語').fill('')
  await page.getByRole('button', { name: '夏', exact: true }).click()
  await expect(page.getByText('思い出 1件')).toBeVisible()
  await page.getByRole('link', { name: /夏の合宿/ }).click()
  await expect(page.getByRole('heading', { name: '夏の合宿' })).toBeVisible()
  // 戻ると検索条件が残っている
  await page.getByRole('button', { name: '戻る' }).click()
  await expect(page.getByText('思い出 1件')).toBeVisible()
  await expect(page).toHaveURL(/y=2015/)
})

test('季節テーマは自動判定され、手動設定が優先される', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-04-15T12:00:00+09:00'))
  await page.goto('./')
  await expect(page.locator('html')).toHaveAttribute('data-season', 'spring')
  await page.goto('#/settings')
  await page.getByRole('group', { name: '季節のテーマ' }).getByRole('button', { name: '秋' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-season', 'autumn')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-season', 'autumn')
  await page.getByRole('group', { name: '季節のテーマ' }).getByRole('button', { name: '自動' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-season', 'spring')
})

test('本番ビルド（CSP 有効）で各画面を開いてもエラーが出ない', async ({ page }) => {
  const errors: string[] = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(e.message))
  await mockItunes(page)
  const id = await createMemory(page, { title: '確認用', date: { p: 'year', y: 2021 }, song: '確認の歌' })
  // フォルダを1つ作っておく
  await page.goto('#/songs')
  await page.getByRole('button', { name: '「確認の歌」のメニュー' }).click()
  await page.getByRole('dialog', { name: '確認の歌' }).getByRole('button', { name: /フォルダに追加/ }).click()
  await page.getByLabel('新しいフォルダの名前').fill('確認用フォルダ')
  await page.getByRole('button', { name: '作って追加' }).click()
  await page.getByRole('dialog', { name: 'フォルダに追加' }).getByRole('button', { name: '閉じる' }).click()
  const folderHref = await page.getByRole('region', { name: 'フォルダ' }).getByRole('link').first().getAttribute('href')
  const songHref = await page.getByRole('link', { name: /確認の歌/ }).getAttribute('href')
  const screens = ['./', `#/memory/${id}`, `#/memory/${id}/edit`, '#/songs', songHref!, folderHref!, '#/songs/folders/nope', '#/songs/import']
  for (const hash of [...screens, '#/groups', '#/groups/new', '#/search', '#/settings', '#/nowhere']) {
    await page.goto(hash)
    await page.waitForTimeout(300)
  }
  await expect(page.getByText('このページは見つかりません。')).toBeVisible()
  // CSP が埋め込まれている
  await expect(page.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute('content', /connect-src 'self' https:\/\/itunes\.apple\.com/)
  expect(errors).toEqual([])
})
