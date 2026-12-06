import { expect, test } from '@playwright/test'
import { addSong, createMemory, mockItunes, setDate } from './helpers.ts'

test('曲を検索して追加し、手入力の曲も追加できる（「聴き始めた日」の項目はない）', async ({ page }) => {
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
  await expect(page.getByRole('link', { name: /チェリー/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /校歌/ })).toBeVisible()
  await expect(page.getByText('2024年4月12日').first()).toBeVisible()
  await expect(page.getByText('聴き始めた日')).toHaveCount(0)

  // 編集画面にも「聴き始めた日」はない
  await page.getByRole('link', { name: '編集' }).click()
  await expect(page.getByRole('button', { name: '保存する' })).toBeVisible()
  await expect(page.getByText('聴き始めた日')).toHaveCount(0)

  // 曲の一覧と詳細では、その曲の最初の思い出の日付を表示する
  await page.goto('#/songs')
  await expect(page.getByRole('link', { name: /チェリー/ })).toContainText('最初の思い出 2024年4月12日')
  await page.getByRole('link', { name: /チェリー/ }).click()
  await expect(page.locator('dt', { hasText: '最初の思い出' }).locator('+ dd')).toHaveText('2024年4月12日')
})

test('曲の「≡」から、思い出から外す・フォルダに入れる・アプリから削除ができる', async ({ page }) => {
  // 「文化祭」は青い歌と赤い歌、「卒業式」は青い歌だけ
  await createMemory(page, { title: '文化祭', date: { p: 'year', y: 2014 }, song: '青い歌' })
  await page.getByRole('link', { name: '編集' }).click()
  await addSong(page, '赤い歌')
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page.getByRole('link', { name: /赤い歌/ })).toBeVisible()
  await createMemory(page, { title: '卒業式', date: { p: 'year', y: 2015 }, song: '青い歌' })

  // ── 思い出から外す（その曲しかない思い出は外せない。元に戻せる）──
  await page.goto('#/songs')
  const blueRow = page.getByRole('link', { name: /青い歌/ })
  await expect(blueRow).toContainText('思い出 2件')
  await page.getByRole('button', { name: '「青い歌」のメニュー' }).click()
  const menu = page.getByRole('dialog', { name: '青い歌' })
  await expect(menu.getByText('2件の思い出に入っています')).toBeVisible()
  await menu.getByRole('button', { name: /思い出から外す/ }).click()
  const unlink = page.getByRole('dialog', { name: '思い出から外す' })
  await expect(unlink.getByRole('checkbox', { name: /卒業式/ })).toBeDisabled()
  await expect(unlink.getByText('この曲しか入っていないため外せません')).toBeVisible()
  await expect(unlink.getByRole('button', { name: '0件の思い出から外す' })).toBeDisabled()
  await unlink.getByRole('checkbox', { name: /文化祭/ }).check()
  await unlink.getByRole('button', { name: '1件の思い出から外す' }).click()
  await expect(page.getByText('1件の思い出から外しました')).toBeVisible()
  await expect(blueRow).toContainText('思い出 1件')
  await page.getByRole('button', { name: '元に戻す' }).click()
  await expect(blueRow).toContainText('思い出 2件')

  // ── フォルダに入れる（新しいフォルダを作る・既存のフォルダに入れる）──
  await page.getByRole('button', { name: '「青い歌」のメニュー' }).click()
  await menu.getByRole('button', { name: /フォルダに追加/ }).click()
  const folderSheet = page.getByRole('dialog', { name: 'フォルダに追加' })
  await folderSheet.getByLabel('新しいフォルダの名前').fill('学生時代')
  await folderSheet.getByRole('button', { name: '作って追加' }).click()
  await expect(folderSheet.getByRole('button', { name: /学生時代/ })).toHaveAttribute('aria-pressed', 'true')
  await folderSheet.getByRole('button', { name: '閉じる' }).click()
  await page.getByRole('button', { name: '「赤い歌」のメニュー' }).click()
  await page.getByRole('dialog', { name: '赤い歌' }).getByRole('button', { name: /フォルダに追加/ }).click()
  await folderSheet.getByRole('button', { name: /学生時代/ }).click()
  await expect(folderSheet.getByRole('button', { name: /学生時代/ })).toHaveAttribute('aria-pressed', 'true')
  await folderSheet.getByRole('button', { name: '閉じる' }).click()

  // 曲タブの上にフォルダが並ぶ
  const strip = page.getByRole('region', { name: 'フォルダ' })
  await expect(strip.getByRole('link', { name: /学生時代/ })).toContainText('2曲')
  await expect(page.getByRole('heading', { name: 'すべての曲（2）' })).toBeVisible()
  await strip.getByRole('link', { name: /学生時代/ }).click()
  await expect(page.getByRole('heading', { name: '学生時代' })).toBeVisible()
  const songsInFolder = page.locator('ul li a[href*="#/songs/"] [class*="rowTitle"]')
  await expect(songsInFolder).toHaveText(['青い歌', '赤い歌'])

  // フォルダの中の「≡」では、このフォルダから外せる（曲は残る。元の位置に戻せる）
  await page.getByRole('button', { name: '「青い歌」のメニュー' }).click()
  await page.getByRole('dialog', { name: '青い歌' }).getByRole('button', { name: /「学生時代」から外す/ }).click()
  await expect(songsInFolder).toHaveText(['赤い歌'])
  await page.getByRole('button', { name: '元に戻す' }).click()
  await expect(songsInFolder).toHaveText(['青い歌', '赤い歌'])

  // フォルダの名前の変更と削除（曲は残る）
  await page.getByRole('button', { name: 'フォルダのメニュー' }).click()
  await page.getByRole('dialog', { name: '学生時代' }).getByRole('button', { name: '名前を変更' }).click()
  await page.getByRole('dialog', { name: 'フォルダの名前' }).getByLabel('フォルダの名前').fill('高校の頃')
  await page.getByRole('dialog', { name: 'フォルダの名前' }).getByRole('button', { name: '保存する' }).click()
  await expect(page.getByRole('heading', { name: '高校の頃' })).toBeVisible()
  await page.getByRole('button', { name: 'フォルダのメニュー' }).click()
  await page.getByRole('dialog', { name: '高校の頃' }).getByRole('button', { name: /フォルダを削除/ }).click()
  await expect(page.getByRole('alertdialog')).toContainText('中の曲（2曲）はアプリに残ります')
  await page.getByRole('alertdialog').getByRole('button', { name: '削除する' }).click()
  await expect(page).toHaveURL(/#\/songs$/)
  await expect(page.getByRole('region', { name: 'フォルダ' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'すべての曲（2）' })).toBeVisible()

  // ── アプリから削除（思い出は残る）──
  await page.getByRole('button', { name: '「赤い歌」のメニュー' }).click()
  await page.getByRole('dialog', { name: '赤い歌' }).getByRole('button', { name: /アプリから削除/ }).click()
  await expect(page.getByRole('alertdialog')).toContainText('「赤い歌」を削除しますか？')
  await page.getByRole('alertdialog').getByRole('button', { name: '削除する' }).click()
  await expect(page.getByText('曲を削除しました')).toBeVisible()
  await expect(page.getByRole('link', { name: /赤い歌/ })).toHaveCount(0)

  // 曲の詳細の右上にも「≡」がある。そこで削除すると一覧に戻る
  await blueRow.click()
  await expect(page.getByRole('heading', { name: '青い歌' })).toBeVisible()
  await page.getByRole('button', { name: '「青い歌」のメニュー' }).click()
  await page.getByRole('dialog', { name: '青い歌' }).getByRole('button', { name: /アプリから削除/ }).click()
  await expect(page.getByRole('alertdialog')).toContainText('「曲未設定」になります')
  await page.getByRole('alertdialog').getByRole('button', { name: '削除する' }).click()
  await expect(page).toHaveURL(/#\/songs$/)
  await expect(page.getByText('まだ曲が登録されていません')).toBeVisible()
  await expect(page.getByRole('link', { name: /青い歌/ })).toHaveCount(0)
  // 思い出そのものは残っている
  await page.goto('./')
  await expect(page.locator('[data-memory-id]')).toHaveCount(2)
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
