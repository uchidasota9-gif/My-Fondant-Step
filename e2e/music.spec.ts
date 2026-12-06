import { expect, test } from '@playwright/test'
import { addSong, mockItunes, setDate } from './helpers.ts'

test('曲を検索して追加し、手入力の曲も追加し、聴き始めた日を思い出とは別に記録できる', async ({ page }) => {
  await mockItunes(page)
  await page.goto('#/memory/new')
  await page.getByPlaceholder('例：入学式の帰り道').fill('入学式の帰り道')
  await setDate(page, { p: 'day', y: 2024, m: 4, d: 12 })

  // 検索して追加
  await page.getByRole('button', { name: '曲を追加' }).click()
  const sheet = page.getByRole('dialog', { name: '曲を追加' })
  await sheet.getByLabel('曲名・アーティスト名で検索').fill('チェリー')
  await expect(sheet.getByText('インディゴ地平線')).toBeVisible()
  await sheet.getByRole('button', { name: /チェリー/ }).click()
  await expect(sheet).toBeHidden()

  // 手入力で追加
  await page.getByRole('button', { name: '曲を追加' }).click()
  await sheet.getByRole('tab', { name: '手入力' }).click()
  await sheet.getByLabel('曲名').fill('校歌')
  await sheet.getByLabel('アーティスト').fill('合唱部')
  await sheet.getByRole('button', { name: 'この曲を登録して追加' }).click()
  await expect(page.getByText('校歌')).toBeVisible()

  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page.getByRole('heading', { name: '入学式の帰り道' })).toBeVisible()

  // 曲ごとに聴き始めた日を記録（思い出の日付とは別。保存後の「編集」で入力する）
  await page.getByRole('link', { name: '編集' }).click()
  await page.getByRole('button', { name: '聴き始めた日を記録する' }).first().click()
  const listen = page.locator('[class*="listen"]').first()
  await setDate(page, { p: 'day', y: 2024, m: 4, d: 10 }, '聴き始めた日', listen)
  await listen.getByRole('button', { name: '閉じる' }).click()
  await expect(page.getByText('聴き始めた日：2024年4月10日')).toBeVisible()
  await page.getByRole('button', { name: '保存する' }).click()

  // 詳細ページ：思い出の日付と、曲ごとの聴き始めた日が別々に表示される
  await expect(page.getByRole('link', { name: /チェリー.*聴き始めた日：2024年4月10日/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /校歌.*聴き始めた日：未記録/ })).toBeVisible()
  await expect(page.getByText('2024年4月12日').first()).toBeVisible()
})

test('同じ曲を複数の思い出に関連付けでき、解除しても曲と思い出は残る', async ({ page }) => {
  await mockItunes(page)
  // 曲から登録する流れ
  await page.goto('#/songs')
  await page.getByRole('button', { name: '曲を登録' }).click()
  const sheet = page.getByRole('dialog', { name: '曲を登録' })
  await sheet.getByLabel('曲名・アーティスト名で検索').fill('back number')
  await sheet.getByRole('button', { name: /高嶺の花子さん/ }).click()
  await expect(page.getByRole('heading', { name: '高嶺の花子さん' })).toBeVisible()
  await expect(page.getByRole('link', { name: /Apple Music で聴く/ })).toHaveAttribute('href', /music\.apple\.com/)

  // この曲の思い出を記録（曲が追加済みの状態で、タイトルと日付だけを入力する）
  await page.getByRole('link', { name: 'この曲の思い出を記録' }).click()
  await expect(page.locator('form').getByText('高嶺の花子さん', { exact: true })).toBeVisible()
  await page.getByPlaceholder('例：入学式の帰り道').fill('夏の帰り道')
  await setDate(page, { p: 'season', y: 2014, s: '夏' })
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page.getByRole('heading', { name: '夏の帰り道' })).toBeVisible()

  // 別の思い出を作り、登録済みの曲を再利用する
  await page.goto('#/memory/new')
  await page.getByPlaceholder('例：入学式の帰り道').fill('十年後の再会')
  await setDate(page, { p: 'year', y: 2024 })
  await page.getByRole('button', { name: '曲を追加' }).click()
  const add = page.getByRole('dialog', { name: '曲を追加' })
  await add.getByRole('tab', { name: /登録済み/ }).click()
  await add.getByRole('button', { name: /高嶺の花子さん/ }).click()
  await addSong(page, 'もう1曲')
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page.getByRole('heading', { name: '十年後の再会' })).toBeVisible()

  // 曲のページに2件の思い出（年ごとのミニ年表）
  await page.getByRole('link', { name: /高嶺の花子さん/ }).click()
  const count = page.locator('dd').filter({ hasText: '件' })
  await expect(count).toContainText('2件')
  await expect(page.getByRole('heading', { name: '2014' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '2024' })).toBeVisible()
  // 解除は「関連付けを整理」から
  await expect(page.getByRole('button', { name: '解除' })).toHaveCount(0)
  await page.getByRole('button', { name: '関連付けを整理' }).click()
  // ほかに曲がない思い出からは解除できない（曲は1曲以上必須）
  await page.getByRole('button', { name: '解除' }).first().click()
  await expect(page.getByText('思い出には曲が1曲以上必要です').first()).toBeVisible()
  await expect(count).toContainText('2件')
  // ほかに曲がある思い出からは解除でき、曲と思い出は残る
  await page.getByRole('button', { name: '解除' }).nth(1).click()
  await expect(count).toContainText('1件')
  await page.goto('#/songs')
  await expect(page.getByText('高嶺の花子さん')).toBeVisible()
  await page.goto('./')
  await expect(page.locator('[data-memory-id]')).toHaveCount(2)
})

test('曲検索に失敗しても手入力で登録できる', async ({ page }) => {
  await mockItunes(page, 'fail')
  await page.goto('#/songs')
  await page.getByRole('button', { name: '曲を登録' }).click()
  const sheet = page.getByRole('dialog', { name: '曲を登録' })
  await sheet.getByLabel('曲名・アーティスト名で検索').fill('何か')
  await sheet.getByRole('button', { name: '検索', exact: true }).click()
  await expect(sheet.getByText(/曲検索に失敗しました/)).toBeVisible()
  await sheet.getByRole('button', { name: '手入力で登録する' }).click()
  await sheet.getByLabel('曲名').fill('オフラインの歌')
  await sheet.getByRole('button', { name: 'この曲を登録して追加' }).click()
  await expect(page.getByRole('heading', { name: 'オフラインの歌' })).toBeVisible()

  // 同じ曲名・アーティストは重複を確認する
  await page.goto('#/songs')
  await page.getByRole('button', { name: '曲を登録' }).click()
  await sheet.getByRole('tab', { name: '手入力' }).click()
  await sheet.getByLabel('曲名').fill('オフラインの歌')
  await sheet.getByRole('button', { name: 'この曲を登録して追加' }).click()
  await expect(page.getByText('同じ曲が登録されています')).toBeVisible()
  await page.getByRole('button', { name: '登録済みの曲を使う' }).click()
  await page.goto('#/songs')
  await expect(page.locator('a[href*="#/songs/"]:not([href$="/import"])')).toHaveCount(1)
})

test.describe('iPhone のブラウザ', () => {
  test.use({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  })

  test('曲を検索できる（iPhone で転送される指定を使わない）', async ({ page }) => {
    await mockItunes(page)
    const requests: string[] = []
    page.on('request', (r) => r.url().includes('itunes.apple.com') && requests.push(r.url()))
    await page.goto('#/songs')
    await page.getByRole('button', { name: '曲を登録' }).click()
    const sheet = page.getByRole('dialog', { name: '曲を登録' })
    await sheet.getByLabel('曲名・アーティスト名で検索').fill('チェリー')
    await expect(sheet.getByText('インディゴ地平線')).toBeVisible()
    expect(requests.length).toBeGreaterThan(0)
    for (const url of requests) expect(new URL(url).searchParams.has('media')).toBe(false)
  })
})
