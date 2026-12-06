import { readFile, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { createMemory, expectOrder, makeJpeg, timelineTitles } from './helpers.ts'

async function buildArchive(page: Page) {
  // 写真2枚・手入力の曲・グループ付きの思い出（曲はフォルダにも入れる）
  // 記録はタイトル・日付・曲だけで行い、残りは「編集」で追加する
  await createMemory(page, { title: '写真と曲のある日', date: { p: 'day', y: 2018, m: 7, d: 7 }, song: '夏の歌' })
  await page.getByRole('link', { name: '詳しく書く' }).click()
  await page.getByPlaceholder('そのとき何があったか、どんな気持ちだったか').fill('七夕の夜。')
  await page
    .locator('input[type=file][accept="image/*"]')
    .setInputFiles([
      { name: 'a.jpg', mimeType: 'image/jpeg', buffer: await makeJpeg(page, 30) },
      { name: 'b.jpg', mimeType: 'image/jpeg', buffer: await makeJpeg(page, 200) },
    ])
  await expect(page.locator('ul[class*="grid"] li')).toHaveCount(2)
  await page.locator('ul[class*="grid"] li').nth(1).getByRole('button', { name: '代表写真にする' }).click()
  await page.getByPlaceholder('新しいグループ名（例：高校時代）').fill('社会人一年目')
  await page.getByRole('button', { name: '作成して追加' }).click()
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page.getByRole('heading', { name: '写真と曲のある日' })).toBeVisible()
  await expect(page.getByText('七夕の夜。')).toBeVisible()

  await createMemory(page, { title: '夏のどこか', date: { p: 'season', y: 2018, s: '夏', approx: true }, song: '夏の歌' })
  await createMemory(page, { title: '冬休み', date: { p: 'season', y: 2018, s: '冬' }, song: '夏の歌' })
  // 前後関係：「夏のどこか」を「写真と曲のある日」より前に
  await page.getByRole('group', { name: '関係の種類' }).getByRole('button', { name: '前', exact: true })
  await page.goto('./')
  await page.locator('[data-memory-id]').filter({ hasText: '夏のどこか' }).locator('a').click()
  await page.getByRole('group', { name: '関係の種類' }).getByRole('button', { name: '前', exact: true }).click()
  await page.getByRole('button', { name: '記録を選んで指定' }).click()
  await page.getByRole('dialog').getByRole('button', { name: /写真と曲のある日/ }).click()
  await expect(page.getByText('この記録は「写真と曲のある日」より前')).toBeVisible()
  // ロック
  await page.getByRole('button', { name: 'ロック', exact: true }).click()
  await expect(page.getByText('ロック中のため、位置は変更できません。')).toBeVisible()
  // 曲をフォルダに入れる
  await page.goto('#/songs')
  await page.getByRole('button', { name: '「夏の歌」のメニュー' }).click()
  await page.getByRole('dialog', { name: '夏の歌' }).getByRole('button', { name: /フォルダに追加/ }).click()
  await page.getByLabel('新しいフォルダの名前').fill('夏のフォルダ')
  await page.getByRole('button', { name: '作って追加' }).click()
  await expect(page.getByRole('dialog', { name: 'フォルダに追加' }).getByRole('button', { name: /夏のフォルダ/ })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('dialog', { name: 'フォルダに追加' }).getByRole('button', { name: '閉じる' }).click()
  // 季節テーマ
  await page.goto('#/settings')
  await page.getByRole('group', { name: '季節のテーマ' }).getByRole('button', { name: '春' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-season', 'spring')
}

async function exportBackup(page: Page, path: string) {
  await page.goto('#/settings')
  await page.getByRole('button', { name: 'バックアップを作成' }).click()
  await expect(page.getByText(/作成しました/)).toBeVisible()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'ダウンロード' }).click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/^fondant-step-backup-\d{8}-\d{4}\.zip$/)
  await file.saveAs(path)
  await expect(page.getByText('最後のバックアップ：まだありません')).toHaveCount(0)
}

async function chooseBackup(page: Page, path: string) {
  await page.goto('#/settings')
  // ファイルの中身を直接渡す（テスト環境の Chromium は日本語を含むパスを読めないため）
  const buffer = await readFile(path)
  await page.locator('input[type=file][accept*="zip"]').setInputFiles({ name: basename(path), mimeType: 'application/zip', buffer })
}

test('写真を含めてバックアップし、別の端末（空の環境）で完全に復元できる', async ({ page, browser }, testInfo) => {
  await buildArchive(page)
  await page.goto('./')
  const order = await timelineTitles(page)
  const path = testInfo.outputPath('backup.zip')
  await exportBackup(page, path)

  // 別の端末：新しいブラウザ環境
  const other = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'ja-JP', timezoneId: 'Asia/Tokyo', serviceWorkers: 'block' })
  const device = await other.newPage()
  await device.goto('http://localhost:4173/')
  await expect(device.getByText('最初の思い出を記録しましょう')).toBeVisible()
  await chooseBackup(device, path)
  await expect(device.getByText('バックアップの内容', { exact: true })).toBeVisible()
  await expect(device.getByText(/思い出 3件・曲 1曲・グループ 1件・写真 2枚・前後関係 1件・フォルダ 1件/)).toBeVisible()
  await device.getByLabel('この端末のデータをバックアップの内容に置き換える').check()
  await device.getByRole('button', { name: '置き換えて復元' }).click()
  await device.getByRole('alertdialog').getByRole('button', { name: '置き換える' }).click()
  await expect(device.getByText('復元しました')).toBeVisible()

  // 再読み込みしても、並び順・写真・曲・フォルダ・グループ・前後関係・ロック・設定が残っている
  await device.reload()
  await expect(device.locator('html')).toHaveAttribute('data-season', 'spring')
  await device.goto('http://localhost:4173/')
  await expectOrder(device, order)
  await expect(device.locator('#band-2018')).toContainText('冬休み')
  await device.locator('[data-memory-id]').filter({ hasText: '写真と曲のある日' }).locator('a').click()
  await expect(device.getByRole('button', { name: /写真 \d を大きく表示/ })).toHaveCount(2)
  await expect(device.locator('[class*="gallery"] img').first()).toBeVisible()
  await expect(device.getByRole('link', { name: '社会人一年目' })).toBeVisible()
  await expect(device.getByText('この記録は「夏のどこか」より後')).toBeVisible()
  await device.goto('http://localhost:4173/')
  await device.locator('[data-memory-id]').filter({ hasText: '夏のどこか' }).locator('a').click()
  await expect(device.getByText('ロック中のため、位置は変更できません。')).toBeVisible()
  await device.goto('http://localhost:4173/#/songs')
  await expect(device.getByRole('region', { name: 'フォルダ' }).getByRole('link', { name: /夏のフォルダ/ })).toContainText('1曲')
  await other.close()
})

test('同じバックアップを「追加」しても重複しない。壊れたファイルでは既存データが変わらない', async ({ page }, testInfo) => {
  await createMemory(page, { title: '大切な記録', date: { p: 'year', y: 2010 } })
  const path = testInfo.outputPath('backup.zip')
  await exportBackup(page, path)

  await chooseBackup(page, path)
  await expect(page.getByText('同じ内容でスキップ')).toBeVisible()
  await expect(page.getByText(/追加：思い出 0件/)).toBeVisible()
  await page.getByRole('button', { name: '追加して復元' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '追加する' }).click()
  await expect(page.getByText('復元しました')).toBeVisible()
  await page.goto('./')
  await expect(page.locator('[data-memory-id]')).toHaveCount(1)

  // 壊れたファイル
  const broken = testInfo.outputPath('broken.zip')
  await writeFile(broken, 'this is not a zip')
  await chooseBackup(page, broken)
  await expect(page.getByText(/ZIP ファイルとして読み込めませんでした/)).toBeVisible()
  await page.goto('./')
  await expect(page.locator('[data-memory-id]')).toHaveCount(1)
  await expect(page.getByText('大切な記録')).toBeVisible()
})

test('別の端末のデータを追加（統合）できる', async ({ page, browser }, testInfo) => {
  await createMemory(page, { title: '端末Aの記録', date: { p: 'month', y: 2012, m: 3 } })
  const path = testInfo.outputPath('a.zip')
  await exportBackup(page, path)

  const other = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'ja-JP', timezoneId: 'Asia/Tokyo', serviceWorkers: 'block' })
  const device = await other.newPage()
  await device.goto('http://localhost:4173/')
  await createMemory(device, { title: '端末Bの記録', date: { p: 'month', y: 2013, m: 3 } })
  await chooseBackup(device, path)
  await expect(device.getByText(/追加：思い出 1件/)).toBeVisible()
  await device.getByRole('button', { name: '追加して復元' }).click()
  await device.getByRole('alertdialog').getByRole('button', { name: '追加する' }).click()
  await expect(device.getByText('復元しました')).toBeVisible()
  await device.goto('http://localhost:4173/')
  await expectOrder(device, ['端末Aの記録', '端末Bの記録'])
  await other.close()
})
