import { expect, test } from '@playwright/test'
import { createMemory, makeJpeg } from './helpers.ts'

test('複数の写真を追加し、代表写真の選択・並び替え・削除ができる', async ({ page }) => {
  // 写真は、記録したあとの「編集」で追加する
  await createMemory(page, { title: '写真の多い日', date: { p: 'day', y: 2023, m: 8, d: 1 } })
  await page.getByRole('link', { name: '詳しく書く' }).click()
  const images = [await makeJpeg(page, 10, 3000, 2000), await makeJpeg(page, 120), await makeJpeg(page, 240)]
  await page
    .locator('input[type=file][accept="image/*"]')
    .setInputFiles(images.map((buffer, i) => ({ name: `photo${i}.jpg`, mimeType: 'image/jpeg', buffer })))
  await expect(page.locator('ul[class*="grid"] li')).toHaveCount(3)
  // 3枚目を代表に
  await page.locator('ul[class*="grid"] li').nth(2).getByRole('button', { name: '代表写真にする' }).click()
  await expect(page.locator('ul[class*="grid"] li').nth(2)).toContainText('代表')
  // 1枚目を後ろへ
  await page.locator('ul[class*="grid"] li').nth(0).getByRole('button', { name: '後ろへ移動' }).click()
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page.getByRole('heading', { name: '写真の多い日' })).toBeVisible()
  // ギャラリー（代表写真を大きく＋残り）
  await expect(page.getByRole('button', { name: /写真 \d を大きく表示/ })).toHaveCount(3)

  // 保存された画像は長辺2048pxに縮小されている
  const sizes = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((res) => {
      const r = indexedDB.open('fondant-step')
      r.onsuccess = () => res(r.result)
    })
    const rows = await new Promise<{ width: number; height: number }[]>((res) => {
      const req = db.transaction('photos').objectStore('photos').getAll()
      req.onsuccess = () => res(req.result)
    })
    db.close()
    return rows.map((r) => Math.max(r.width, r.height)).sort((a, b) => b - a)
  })
  expect(sizes[0]).toBe(2048)

  // 全画面表示
  await page.getByRole('button', { name: '写真 1 を大きく表示' }).click()
  await expect(page.getByRole('dialog', { name: '写真' })).toBeVisible()
  await expect(page.getByText('3 / 3')).toBeVisible()
  await page.getByRole('button', { name: '閉じる' }).click()

  // タイムラインに代表写真が出る
  await page.goto('./')
  await expect(page.locator('[data-memory-id] [class*="cover"] img')).toHaveCount(1)

  // 編集で1枚削除
  await page.locator('[data-memory-id] a').first().click()
  await page.getByRole('link', { name: '編集' }).click()
  await page.locator('ul[class*="grid"] li').first().getByRole('button', { name: 'この写真を外す' }).click()
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page.getByRole('button', { name: /写真 \d を大きく表示/ })).toHaveCount(2)
  await page.reload()
  await expect(page.getByRole('button', { name: /写真 \d を大きく表示/ })).toHaveCount(2)
})

test('期間グループ：日付が離れていても所属でき、複数所属・枠とラベル・強調表示ができる', async ({ page }) => {
  // 4/10 と 4/25 は同じ旅行、4/15 は別の出来事
  const trip1 = await createMemory(page, { title: '旅行1日目', date: { p: 'day', y: 2024, m: 4, d: 10 } })
  await createMemory(page, { title: '別の出来事', date: { p: 'day', y: 2024, m: 4, d: 15 } })
  await createMemory(page, { title: '旅行の続き', date: { p: 'day', y: 2024, m: 4, d: 25 } })
  await createMemory(page, { title: '旅行の翌日', date: { p: 'day', y: 2024, m: 4, d: 26 } })

  // 思い出の入力画面からグループを作って所属させる
  await page.goto(`#/memory/${trip1}/edit`)
  await page.getByPlaceholder('新しいグループ名（例：高校時代）').fill('春の旅')
  await page.getByRole('button', { name: '作成して追加' }).click()
  await page.getByPlaceholder('新しいグループ名（例：高校時代）').fill('大学時代')
  await page.getByRole('button', { name: '作成して追加' }).click()
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page.getByRole('link', { name: '春の旅' })).toBeVisible()
  await expect(page.getByRole('link', { name: '大学時代' })).toBeVisible()

  // グループのページから、離れた記録を追加
  await page.getByRole('link', { name: '春の旅' }).click()
  await page.getByRole('button', { name: '思い出を追加' }).click()
  const picker = page.getByRole('dialog', { name: /に追加する思い出/ })
  await picker.getByRole('button', { name: /旅行の続き/ }).click()
  await picker.getByRole('button', { name: /旅行の翌日/ }).click()
  await picker.getByRole('button', { name: '2件を追加' }).click()
  await expect(page.getByText('思い出（3）')).toBeVisible()

  // タイムライン：連続する2件（4/25・4/26）は枠、離れた4/10はラベル
  await page.goto('./')
  const frame = page.locator('[class*="frame"][data-depth]')
  await expect(frame).toHaveCount(1)
  await expect(frame).toContainText('春の旅')
  await expect(frame).toContainText('旅行の続き')
  await expect(frame).toContainText('旅行の翌日')
  const first = page.locator('[data-memory-id]').filter({ hasText: '旅行1日目' })
  await expect(first.locator('[class*="_label_"]').filter({ hasText: '春の旅' })).toBeVisible()
  await expect(first.locator('[class*="_label_"]').filter({ hasText: '大学時代' })).toBeVisible()

  // 「ラベルのみ」にすると枠は消える
  await page.goto('#/groups')
  // 年表のカードも「春の旅」を含むため、グループの一覧に切り替わってから押す
  await expect(page.getByRole('heading', { name: '期間グループ', level: 1 })).toBeVisible()
  await page.getByRole('link', { name: /春の旅/ }).click()
  await page.getByRole('link', { name: '編集' }).click()
  await page.getByLabel(/ラベルのみ/).check()
  await page.getByRole('button', { name: '保存する' }).click()
  // 保存が終わって詳細の画面に戻ってから、年表を開き直す（保存の途中で開き直すと保存が途切れる）
  await expect(page).toHaveURL(/#\/groups\/[^/]+$/)
  await page.goto('./')
  await expect(page.locator('[class*="frame"][data-depth]')).toHaveCount(0)

  // タイムラインで強調表示（他の記録は淡くなる）
  await page.goto('#/groups')
  // 年表のカードも「春の旅」を含むため、グループの一覧に切り替わってから押す
  await expect(page.getByRole('heading', { name: '期間グループ', level: 1 })).toBeVisible()
  await page.getByRole('link', { name: /春の旅/ }).click()
  await page.getByRole('link', { name: 'タイムラインで見る' }).click()
  await expect(page.getByText('3件を強調表示')).toBeVisible()
  await expect(page.locator('[data-memory-id][data-dimmed]')).toHaveCount(1)
  await expect(page.locator('[data-memory-id][data-dimmed]')).toContainText('別の出来事')
})
