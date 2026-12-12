import { expect, test, type Locator, type Page } from '@playwright/test'
import { addSong, createMemory } from './helpers.ts'

/** お知らせ（「元に戻す」付き）が、選択中の操作の帯に重なっていない */
async function expectToastClearOfBar(page: Page, bar: Locator) {
  const toast = page.getByRole('status').locator(':scope > div')
  await expect(async () => {
    const t = await toast.boundingBox()
    const b = await bar.boundingBox()
    expect(t).not.toBeNull()
    expect(b).not.toBeNull()
    expect(t!.y + t!.height <= b!.y || t!.y >= b!.y + b!.height).toBe(true)
  }).toPass()
}

test('曲の選択モード：1タップで選び、まとめてフォルダに追加・削除（元に戻せる）・フォルダから外せる', async ({ page }) => {
  test.setTimeout(90_000)
  // 「文化祭」は青い歌と赤い歌、「卒業式」は青い歌だけ、「入学式」は緑の歌
  await createMemory(page, { title: '文化祭', date: { p: 'year', y: 2014 }, song: '青い歌' })
  await page.getByRole('link', { name: '編集' }).click()
  await addSong(page, '赤い歌')
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page.getByRole('link', { name: /赤い歌/ })).toBeVisible()
  await createMemory(page, { title: '卒業式', date: { p: 'year', y: 2015 }, song: '青い歌' })
  await createMemory(page, { title: '入学式', date: { p: 'year', y: 2012 }, song: '緑の歌' })

  await page.goto('#/songs')
  await expect(page.getByRole('heading', { name: 'すべての曲（3）' })).toBeVisible()
  await page.getByRole('button', { name: '選択', exact: true }).click()
  // 選択モードでは、行を押すと選ぶ（曲の画面には移らない）。≡メニューは出さない
  const blue = page.getByRole('checkbox', { name: /青い歌/ })
  const red = page.getByRole('checkbox', { name: /赤い歌/ })
  const green = page.getByRole('checkbox', { name: /緑の歌/ })
  await expect(page.getByRole('button', { name: '「青い歌」のメニュー' })).toHaveCount(0)
  const bar = page.getByRole('toolbar', { name: '選んだ曲の操作' })
  await expect(bar).toContainText('曲をタップして選んでください')
  await expect(bar.getByRole('button', { name: '削除' })).toBeDisabled()
  await blue.click()
  await red.click()
  await expect(blue).toHaveAttribute('aria-checked', 'true')
  await expect(green).toHaveAttribute('aria-checked', 'false')
  await expect(page).toHaveURL(/#\/songs$/)
  await expect(bar).toContainText('2曲を選択中')
  // もう一度押すと外れる
  await red.click()
  await expect(bar).toContainText('1曲を選択中')
  await red.click()

  // ── まとめてフォルダに追加（新しいフォルダを作る）──
  await bar.getByRole('button', { name: 'フォルダに追加' }).click()
  const folderSheet = page.getByRole('dialog', { name: 'フォルダに追加' })
  await expect(folderSheet).toContainText('選んだ2曲を入れるフォルダ')
  await folderSheet.getByLabel('新しいフォルダの名前').fill('整理用')
  await folderSheet.getByRole('button', { name: '作って追加' }).click()
  await expect(page.getByText('フォルダ「整理用」を作り、2曲を入れました')).toBeVisible()
  await expect(page.getByRole('region', { name: 'フォルダ' }).getByRole('link', { name: /整理用/ })).toContainText('2曲')
  // 追加したあとも選んだまま。既存のフォルダに入れると、入っていない曲だけ足す
  await green.click()
  await bar.getByRole('button', { name: 'フォルダに追加' }).click()
  await expect(folderSheet.getByRole('button', { name: /整理用/ })).toContainText('選んだ曲のうち2曲が入っています')
  await folderSheet.getByRole('button', { name: /整理用/ }).click()
  await expect(page.getByText('「整理用」に1曲を追加しました')).toBeVisible()
  await expect(page.getByRole('region', { name: 'フォルダ' }).getByRole('link', { name: /整理用/ })).toContainText('3曲')

  // 「すべて選択」と「選択を解除」
  await expect(page.getByRole('button', { name: '選択を解除' })).toBeVisible()
  await page.getByRole('button', { name: '選択を解除' }).click()
  await expect(bar).toContainText('曲をタップして選んでください')
  await page.getByRole('button', { name: 'すべて選択' }).click()
  await expect(bar).toContainText('3曲を選択中')
  await page.getByRole('button', { name: '選択を解除' }).click()

  // 絞り込みで隠れた曲は、選んでいても操作の対象にしない
  await green.click()
  await page.getByLabel('曲を絞り込む').fill('青')
  await expect(bar).toContainText('曲をタップして選んでください')
  await page.getByLabel('曲を絞り込む').fill('')
  await expect(bar).toContainText('1曲を選択中')
  await green.click()

  // ── まとめて削除（確認に曲名・外れる思い出・曲未設定になる思い出を出す。元に戻せる）──
  await blue.click()
  await red.click()
  await bar.getByRole('button', { name: '削除' }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('2曲を削除しますか？')
  await expect(dialog).toContainText('「赤い歌」')
  await expect(dialog).toContainText('「青い歌」')
  await expect(dialog).toContainText('選んだ曲と思い出2件との関連付けも解除されます')
  await expect(dialog).toContainText('フォルダ1件からも外れます')
  await expect(dialog).toContainText('このうち2件は、ほかに曲がないため「曲未設定」になります')
  await dialog.getByRole('button', { name: '2曲を削除する' }).click()
  await expect(page.getByText('2曲を削除しました')).toBeVisible()
  await expectToastClearOfBar(page, bar)
  await expect(page.getByRole('heading', { name: 'すべての曲（1）' })).toBeVisible()
  await expect(bar).toContainText('曲をタップして選んでください')
  await page.getByRole('button', { name: '元に戻す' }).click()
  await expect(page.getByText('2曲を元に戻しました')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'すべての曲（3）' })).toBeVisible()

  // すべての曲を削除すると、操作の帯も消える（元に戻すと、曲も帯も戻る）
  await page.getByRole('button', { name: 'すべて選択' }).click()
  await bar.getByRole('button', { name: '削除' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '3曲を削除する' }).click()
  await expect(page.getByText('まだ曲が登録されていません')).toBeVisible()
  await expect(bar).toHaveCount(0)
  await page.getByRole('button', { name: '元に戻す' }).click()
  await expect(page.getByText('3曲を元に戻しました')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'すべての曲（3）' })).toBeVisible()
  await expect(bar).toBeVisible()

  // 「完了」で選択モードを終える。思い出との関連とフォルダの中の位置も戻っている
  await page.getByRole('button', { name: '完了' }).click()
  await expect(page.getByRole('toolbar', { name: '選んだ曲の操作' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: /青い歌/ })).toContainText('思い出 2件')
  await expect(page.getByRole('link', { name: /赤い歌/ })).toContainText('思い出 1件')
  await page.getByRole('region', { name: 'フォルダ' }).getByRole('link', { name: /整理用/ }).click()
  await expect(page.getByRole('heading', { name: '整理用' })).toBeVisible()
  const songsInFolder = page.locator('ul li a[href*="#/songs/"] [class*="rowTitle"]')
  await expect(songsInFolder).toHaveText(['赤い歌', '青い歌', '緑の歌'])

  // ── フォルダの中：まとめてフォルダから外す（曲は残る。元に戻せる）──
  // 画面を低くして、帯が画面の下の端に付いたときも、お知らせが帯を隠さないことを確かめる
  await page.setViewportSize({ width: 390, height: 460 })
  await page.getByRole('button', { name: '選択', exact: true }).click()
  await page.getByRole('checkbox', { name: /赤い歌/ }).click()
  await page.getByRole('checkbox', { name: /緑の歌/ }).click()
  const folderBar = page.getByRole('toolbar', { name: '選んだ曲の操作' })
  await expect(folderBar.getByRole('button', { name: 'アプリから削除' })).toBeEnabled()
  await folderBar.getByRole('button', { name: 'フォルダから外す' }).click()
  await expect(page.getByText('「整理用」から2曲を外しました（曲は残っています）')).toBeVisible()
  await expectToastClearOfBar(page, folderBar)
  // 上までスクロールすると、帯は画面の下の端に付く。お知らせは帯の上へ移る
  await page.evaluate(() => window.scrollTo(0, 0))
  await expect(async () => {
    const box = await folderBar.boundingBox()
    expect(Math.round(box!.y + box!.height)).toBeGreaterThanOrEqual(458)
  }).toPass()
  await expectToastClearOfBar(page, folderBar)
  await expect(page.getByRole('checkbox')).toHaveCount(1)
  await page.getByRole('button', { name: '元に戻す' }).click()
  await expect(page.getByRole('checkbox')).toHaveCount(3)
  // ほかのフォルダに入れるときは、このフォルダは候補に出さない
  await page.getByRole('checkbox', { name: /青い歌/ }).click()
  await folderBar.getByRole('button', { name: 'フォルダに追加' }).click()
  await expect(folderSheet.getByRole('button', { name: /整理用/ })).toHaveCount(0)
  await folderSheet.getByRole('button', { name: '閉じる' }).click()
  await page.getByRole('button', { name: '完了' }).click()
  await expect(songsInFolder).toHaveText(['赤い歌', '青い歌', '緑の歌'])
  await page.goto('#/songs')
  await expect(page.getByRole('heading', { name: 'すべての曲（3）' })).toBeVisible()
})
