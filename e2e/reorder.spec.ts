import { expect, type Page, test } from '@playwright/test'
import { createMemory, expectOrder, timelineTitles, touchDrag } from './helpers.ts'

async function setup(page: Page) {
  await createMemory(page, { title: '3月の記録', date: { p: 'day', y: 2024, m: 3, d: 2 } })
  await createMemory(page, { title: '春の記録', date: { p: 'season', y: 2024, s: '春' } })
  await createMemory(page, { title: '4月20日の記録', date: { p: 'day', y: 2024, m: 4, d: 20 } })
  await createMemory(page, { title: '5月10日の記録', date: { p: 'day', y: 2024, m: 5, d: 10 } })
  await createMemory(page, { title: '8月の記録', date: { p: 'day', y: 2024, m: 8, d: 1 } })
  await page.goto('./')
  await expect(page.locator('[data-memory-id]')).toHaveCount(5)
  await expectOrder(page, ['3月の記録', '春の記録', '4月20日の記録', '5月10日の記録', '8月の記録'])
}

const card = (page: Page, title: string) => page.locator('[data-memory-id]').filter({ hasText: title })
const handle = (page: Page, title: string) => card(page, title).getByRole('button', { name: /をドラッグして移動/ })

async function centerOf(locator: ReturnType<Page['locator']>) {
  const b = (await locator.boundingBox())!
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}

/** 2枚のカードの間（境目）の y 座標 */
async function gapBetween(page: Page, upper: string, lower: string) {
  const a = (await card(page, upper).boundingBox())!
  const b = (await card(page, lower).boundingBox())!
  return (a.y + a.height + b.y) / 2
}

test('通常モードではドラッグできず、並び替えモードでも専用ハンドル以外では動かない', async ({ page }) => {
  await setup(page)
  // 通常モード：ハンドルが存在しない
  await expect(page.getByRole('button', { name: /をドラッグして移動/ })).toHaveCount(0)
  const from = await centerOf(card(page, '春の記録'))
  await touchDrag(page, from, { x: from.x, y: from.y + 220 })
  await expectOrder(page, ['3月の記録', '春の記録', '4月20日の記録', '5月10日の記録', '8月の記録'])

  // 並び替えモード：カード本体をなぞってもドラッグは始まらない（スクロールと干渉しない）
  await page.getByRole('button', { name: '並び替え' }).click()
  await expect(page.getByRole('button', { name: /をドラッグして移動/ })).toHaveCount(5)
  const body = await centerOf(card(page, '春の記録').locator('[class*="cardTitle"]'))
  await touchDrag(page, body, { x: body.x, y: body.y + 220 }, {
    beforeRelease: async () => {
      await expect(page.locator('[class*="dragInfo"]')).toHaveCount(0)
    },
  })
  await expectOrder(page, ['3月の記録', '春の記録', '4月20日の記録', '5月10日の記録', '8月の記録'])
})

test('ハンドルでドラッグすると、離す前に移動先が表示され、日付は変わらず、元に戻せる', async ({ page }) => {
  await setup(page)
  await page.getByRole('button', { name: '並び替え' }).click()
  const from = await centerOf(handle(page, '春の記録'))
  const y = await gapBetween(page, '4月20日の記録', '5月10日の記録')
  await touchDrag(page, from, { x: from.x, y }, {
    beforeRelease: async () => {
      const info = page.locator('[class*="dragInfo"]')
      await expect(info).toContainText('移動先')
      await expect(info).toContainText('4月20日の記録')
      await expect(info).toContainText('5月10日の記録')
      await expect(info).toContainText('日付は変わりません')
      // 移動先のプレビュー枠
      await expect(page.locator('[class*="indicator"]')).toBeAttached()
    },
  })
  await expect(page.getByText('「春の記録」を移動しました')).toBeVisible()
  await expectOrder(page, ['3月の記録', '4月20日の記録', '春の記録', '5月10日の記録', '8月の記録'])
  // 日付は変わらない
  await expect(card(page, '春の記録')).toContainText('春')
  await page.reload()
  await page.getByRole('button', { name: '並び替え' }).click()
  await expectOrder(page, ['3月の記録', '4月20日の記録', '春の記録', '5月10日の記録', '8月の記録'])

  // 元に戻す（並び替えモードの「元に戻す」）
  const from2 = await centerOf(handle(page, '春の記録'))
  const y2 = await gapBetween(page, '3月の記録', '4月20日の記録')
  await touchDrag(page, from2, { x: from2.x, y: y2 })
  await expectOrder(page, ['3月の記録', '春の記録', '4月20日の記録', '5月10日の記録', '8月の記録'])
  await page.locator('[class*="toolbar"]').getByRole('button', { name: '元に戻す' }).click()
  await expect(page.getByText('移動を元に戻しました')).toBeVisible()
  await expectOrder(page, ['3月の記録', '4月20日の記録', '春の記録', '5月10日の記録', '8月の記録'])

  // 詳細ページでも日付は元のまま
  await page.getByRole('button', { name: '完了' }).click()
  await card(page, '春の記録').locator('a').click()
  await expect(page.getByText('2024年 春').first()).toBeVisible()
  await expect(page.getByText(/手動（期間の/)).toBeVisible()
})

test('日付の範囲外には置けない（離しても何も起きない）', async ({ page }) => {
  await setup(page)
  await page.getByRole('button', { name: '並び替え' }).click()
  const from = await centerOf(handle(page, '春の記録'))
  const last = (await card(page, '8月の記録').boundingBox())!
  await touchDrag(page, from, { x: from.x, y: last.y + last.height + 8 }, {
    beforeRelease: async () => {
      await expect(page.locator('[class*="dragInfo"]')).toContainText('範囲外')
      await expect(page.locator('[class*="indicator"][data-invalid]')).toBeAttached()
    },
  })
  await expect(page.getByText('を移動しました')).toHaveCount(0)
  await expectOrder(page, ['3月の記録', '春の記録', '4月20日の記録', '5月10日の記録', '8月の記録'])
})

test('「毎回確認する」設定では離した後に確認し、キャンセルすると動かない', async ({ page }) => {
  await setup(page)
  await page.goto('#/settings')
  await page.getByLabel('毎回確認する').click()
  await expect(page.getByLabel('毎回確認する')).toBeChecked()
  await page.goto('./')
  await page.getByRole('button', { name: '並び替え' }).click()
  const from = await centerOf(handle(page, '春の記録'))
  const y = await gapBetween(page, '4月20日の記録', '5月10日の記録')
  await touchDrag(page, from, { x: from.x, y })
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('「春の記録」を移動しますか？')
  await expect(dialog).toContainText('日付（2024年 春）は変わりません')
  await dialog.getByRole('button', { name: 'キャンセル' }).click()
  await expectOrder(page, ['3月の記録', '春の記録', '4月20日の記録', '5月10日の記録', '8月の記録'])
})

test('ロックした記録は動かせない。ドラッグ以外の操作（1つ下へ・期間内の位置）もできる', async ({ page }) => {
  await setup(page)
  await page.getByRole('button', { name: '並び替え' }).click()
  // カードをタップ → 位置の調整シート
  await card(page, '春の記録').getByRole('button', { name: '春の記録の位置を調整' }).click()
  const sheet = page.getByRole('dialog', { name: '春の記録' })
  await sheet.getByRole('button', { name: '1つ下へ' }).click()
  await expectOrder(page, ['3月の記録', '4月20日の記録', '春の記録', '5月10日の記録', '8月の記録'])
  // 「初め」＝春（3〜5月）の初めのほう（3月中旬）。3月2日の記録よりは後
  await sheet.getByRole('button', { name: '初め' }).click()
  await expectOrder(page, ['3月の記録', '春の記録', '4月20日の記録', '5月10日の記録', '8月の記録'])
  await expect(sheet.getByText('手動（期間の初めあたり）')).toBeVisible()
  await sheet.getByRole('button', { name: 'ロック', exact: true }).click()
  await expect(sheet.getByText('ロック中のため、位置は変更できません。')).toBeVisible()
  await expect(sheet.getByRole('button', { name: '1つ下へ' })).toBeDisabled()
  await sheet.getByRole('button', { name: '閉じる' }).click()
  await expect(handle(page, '春の記録')).toHaveCount(0)
  await expect(card(page, '春の記録').getByLabel('ロック中（移動できません）')).toBeVisible()
})

test('前後関係：日付が曖昧な記録の順番を指定でき、矛盾する指定は理由付きで拒否される', async ({ page }) => {
  await setup(page)
  await card(page, '5月10日の記録').locator('a').click()
  // 「5月10日の記録」を「春の記録」より前にする → 春の記録が5月10日以降（5月末まで）に動く
  await page.getByRole('group', { name: '関係の種類' }).getByRole('button', { name: '前', exact: true }).click()
  await page.getByRole('button', { name: '記録を選んで指定' }).click()
  await page.getByRole('dialog').getByRole('button', { name: /春の記録/ }).click()
  await expect(page.getByText('この記録は「春の記録」より前')).toBeVisible()
  await page.goto('./')
  await expectOrder(page, ['3月の記録', '4月20日の記録', '5月10日の記録', '春の記録', '8月の記録'])

  // 8月の記録を春の記録より前にはできない（日付上ありえない）
  await card(page, '8月の記録').locator('a').click()
  await page.getByRole('group', { name: '関係の種類' }).getByRole('button', { name: '前', exact: true }).click()
  await page.getByRole('button', { name: '記録を選んで指定' }).click()
  await page.getByRole('dialog').getByRole('button', { name: /春の記録/ }).click()
  await expect(page.getByRole('alertdialog')).toContainText('指定できません')
  await expect(page.getByRole('alertdialog')).toContainText('日付の上では')
})

test('同時期の指定で、2件が隣り合って同じ位置に並ぶ', async ({ page }) => {
  await setup(page)
  await card(page, '3月の記録').locator('a').click()
  await page.getByRole('group', { name: '関係の種類' }).getByRole('button', { name: '同時期' }).click()
  await page.getByRole('button', { name: '記録を選んで指定' }).click()
  await page.getByRole('dialog').getByRole('button', { name: /春の記録/ }).click()
  await expect(page.getByText('この記録は「春の記録」と同時期')).toBeVisible()
  await page.goto('./')
  await expect
    .poll(async () => {
      const titles = await timelineTitles(page)
      return Math.abs(titles.indexOf('3月の記録') - titles.indexOf('春の記録'))
    })
    .toBe(1)
  await expect(card(page, '春の記録')).toContainText('同時期')
})
