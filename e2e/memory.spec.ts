import { expect, test } from '@playwright/test'
import { addSong, createMemory, setDate, timelineTitles } from './helpers.ts'

test('曖昧な日付の思い出を記録でき、再読み込みしても残る', async ({ page }) => {
  await page.goto('./')
  await expect(page.getByText('最初の思い出を記録しましょう')).toBeVisible()

  await createMemory(page, { title: '春の部活見学', date: { p: 'season', y: 2015, s: '春', approx: true }, body: '音楽室の窓から桜が見えた。' })
  await expect(page.getByRole('heading', { name: '春の部活見学' })).toBeVisible()
  await expect(page.getByText('2015年 春頃').first()).toBeVisible()

  await createMemory(page, { title: '入学式', date: { p: 'day', y: 2015, m: 4, d: 8 } })
  await createMemory(page, { title: 'GWの合宿', date: { p: 'month', y: 2015, m: 5 } })
  await createMemory(page, { title: 'あの年', date: { p: 'year', y: 2016 } })
  await createMemory(page, { title: '大学の一年', date: { p: 'month', y: 2019, m: 4 }, end: { p: 'month', y: 2020, m: 3 } })

  await page.reload()
  await page.goto('./')
  await page.reload()
  await expect(page.locator('[data-memory-id]')).toHaveCount(5)
  // 日付精度が異なっても、位置（区間の中央）の順に並ぶ
  expect(await timelineTitles(page)).toEqual(['入学式', '春の部活見学', 'GWの合宿', 'あの年', '大学の一年'])
  // 年ごとの見出しと、記録のない年の畳み込み
  await expect(page.locator('#year-2015')).toBeVisible()
  await expect(page.locator('#year-2016')).toBeVisible()
  await expect(page.getByText('2017 – 2018')).toBeVisible()
  // 曖昧な日付の表示
  await expect(page.locator('[data-memory-id]').filter({ hasText: '大学の一年' })).toContainText('4月〜2020年3月')
})

test('冬は年の境目の帯に表示される', async ({ page }) => {
  await createMemory(page, { title: '12月の記録', date: { p: 'day', y: 2024, m: 12, d: 20 } })
  await createMemory(page, { title: '雪の日', date: { p: 'season', y: 2024, s: '冬' } })
  await createMemory(page, { title: '1月の記録', date: { p: 'day', y: 2025, m: 1, d: 10 } })
  await page.goto('./')
  const band = page.locator('#band-2024')
  await expect(band).toContainText('2024〜25 冬')
  await expect(band).toContainText('雪の日')
  expect(await timelineTitles(page)).toEqual(['12月の記録', '雪の日', '1月の記録'])
  // 入力画面のプレビューも帯の説明になる
  await page.goto('#/memory/new')
  await setDate(page, { p: 'season', y: 2024, s: '冬' })
  await expect(page.getByText('2024年と2025年の境目（冬の帯）')).toBeVisible()
})

test('不明な月日を勝手に補わない（細かい精度に切り替えたら選択を求める）', async ({ page }) => {
  await page.goto('#/memory/new')
  await page.getByPlaceholder('例：入学式の帰り道').fill('精度の確認')
  await page.getByRole('group', { name: '日付の精度' }).getByRole('button', { name: '年', exact: true }).click()
  await page.getByRole('group', { name: '日付の精度' }).getByRole('button', { name: '年月', exact: true }).click()
  await expect(page.getByText('月を選んでください').first()).toBeVisible()
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page).toHaveURL(/memory\/new/)
})

test('入力途中の内容は下書きとして残り、続きから入力できる', async ({ page }) => {
  await page.goto('#/memory/new')
  await page.getByPlaceholder('例：入学式の帰り道').fill('書きかけの思い出')
  await addSong(page, '下書きの曲')
  await page.waitForTimeout(700)
  await page.reload()
  await expect(page.getByText('入力途中の内容があります')).toBeVisible()
  await page.getByRole('button', { name: '続きから入力する' }).click()
  await expect(page.getByPlaceholder('例：入学式の帰り道')).toHaveValue('書きかけの思い出')
  await expect(page.getByText('下書きの曲')).toBeVisible()
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page.getByRole('heading', { name: '書きかけの思い出' })).toBeVisible()
  // 保存後は下書きが消える
  await page.goto('#/memory/new')
  await expect(page.getByPlaceholder('例：入学式の帰り道')).toHaveValue('')
})

test('思い出を編集・削除できる（任意項目は空でも保存できる）', async ({ page }) => {
  const id = await createMemory(page, { title: '編集前', date: { p: 'year', y: 2020 } })
  // 文章がないときは「詳しく書く」から編集できる
  await page.getByRole('link', { name: '詳しく書く' }).click()
  await page.getByPlaceholder('例：入学式の帰り道').fill('編集後')
  // 「当時の状況」は廃止した
  await expect(page.getByText('当時の状況')).toHaveCount(0)
  await page.getByLabel('学年の区分').selectOption('junior')
  await page.getByLabel('学年', { exact: true }).selectOption('2')
  await page.getByPlaceholder('例：15、15〜16').fill('14')
  await page.getByLabel('所属を追加').fill('吹奏楽部')
  await page.getByLabel('所属を追加').press('Enter')
  await page.getByPlaceholder('例：地元の駅前').fill('音楽室')
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page.getByRole('heading', { name: '編集後' })).toBeVisible()
  await expect(page.getByText('中学2年生　14歳')).toBeVisible()
  await expect(page.getByText('吹奏楽部')).toBeVisible()
  await expect(page.getByText('音楽室')).toBeVisible()

  await page.getByRole('button', { name: 'この思い出を削除' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '削除する' }).click()
  await expect(page).toHaveURL(/#\/$/)
  await page.goto(`#/memory/${id}`)
  await expect(page.getByText('この思い出は見つかりません')).toBeVisible()
})

test('追加画面はタイトル・日付（年月）・曲だけで、曲がないと保存できない', async ({ page }) => {
  await page.goto('#/memory/new')
  // 日付は「年月」が初期
  await expect(page.getByRole('group', { name: '日付の精度' }).getByRole('button', { name: '年月', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  // 文章・写真・グループ・当時のことは表示しない
  await expect(page.getByPlaceholder('そのとき何があったか、どんな気持ちだったか')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '写真を追加' })).toHaveCount(0)
  await expect(page.getByPlaceholder('新しいグループ名（例：高校時代）')).toHaveCount(0)
  await expect(page.getByLabel('学年の区分')).toHaveCount(0)
  await expect(page.getByText('保存したあと「編集」から追加できます')).toBeVisible()

  await page.getByPlaceholder('例：入学式の帰り道').fill('曲のない記録')
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page.getByText('曲を1曲以上追加してください').first()).toBeVisible()
  await expect(page).toHaveURL(/memory\/new/)

  await addSong(page, 'あの頃の歌')
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page.getByRole('heading', { name: '曲のない記録' })).toBeVisible()

  // 編集でも、最後の1曲は外せない
  await page.getByRole('button', { name: '解除' }).click()
  await expect(page.getByText('思い出には曲が1曲以上必要です').first()).toBeVisible()
  await page.getByRole('link', { name: '編集' }).click()
  await page.getByRole('button', { name: 'この曲を外す' }).click()
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page.getByText('曲を1曲以上追加してください').first()).toBeVisible()
  await expect(page).toHaveURL(/edit$/)
})
