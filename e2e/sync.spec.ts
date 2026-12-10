import { type Browser, type BrowserContext, expect, type Locator, type Page, test } from '@playwright/test'
import { FakeGoogle } from './fakeGoogle.ts'
import { createMemory, makeJpeg } from './helpers.ts'

/**
 * 同期：PC（Windows の Chrome）と iPhone の2台で、同じ Google アカウント（模擬）を使って記録をそろえる。
 * Google との通信はテストの中の模擬が答える（実際の Google には接続しない）。
 */

const PASSPHRASE = 'はるのうみ と ゆきだるま'
const PC_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'

// 合言葉から鍵を作る処理（本番と同じ回数）や、写真の送受信を含むため長めにする
test.describe.configure({ timeout: 120_000 })

type Kind = 'pc' | 'phone'

const contexts: BrowserContext[] = []
test.afterEach(async () => {
  for (const c of contexts.splice(0)) await c.close()
})

/** 端末を1台用意する（同じ模擬の Google につなぐ） */
async function openDevice(browser: Browser, baseURL: string | undefined, google: FakeGoogle, kind: Kind): Promise<Page> {
  const context = await browser.newContext({
    baseURL,
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    serviceWorkers: 'block',
    deviceScaleFactor: 1,
    ...(kind === 'pc'
      ? { viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false, userAgent: PC_UA }
      : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: IPHONE_UA }),
  })
  contexts.push(context)
  await google.attach(context)
  const page = await context.newPage()
  await page.goto('./')
  return page
}

const syncSection = (page: Page) => page.locator('#sync')

/** 同期の表示（PC は左のメニューの下、スマホは上の帯） */
const indicator = (page: Page) => page.getByRole('link', { name: /^同期：/ })

/** 設定の「同期」で Google とつなぐ（画面に出たコードを、模擬の Google で許可する） */
async function linkGoogle(page: Page, google: FakeGoogle) {
  await page.goto('#/settings')
  const sync = syncSection(page)
  await expect(sync.getByRole('heading', { name: '同期（ほかの端末と記録をそろえる）' })).toBeVisible()
  await sync.getByRole('button', { name: 'Google ドライブとつなぐ' }).click()
  const code = sync.getByText(/^[A-Z]{4}-[A-Z]{4}$/)
  await expect(code).toBeVisible()
  await expect(sync.getByText(/入力されるのを待っています…（コードの有効期限：あと30分）/)).toBeVisible()
  await expect(sync.getByRole('link', { name: 'Google のページを開く' })).toHaveAttribute('href', 'https://www.google.com/device')
  google.approve((await code.innerText()).trim())
  // Google のページからアプリに戻ってきたときは、待たずに確かめる
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
}

/** 保存してある同期の状態（DB の syncState） */
async function savedStatus(page: Page): Promise<{ phase: string; lastSyncAt: string | null }> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('fondant-step')
      r.onsuccess = () => resolve(r.result)
      r.onerror = () => reject(r.error)
    })
    const row = await new Promise<{ value: { phase: string; lastSyncAt: string | null } } | undefined>((resolve, reject) => {
      const req = db.transaction('syncState').objectStore('syncState').get('status')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    db.close()
    return row?.value ?? { phase: 'off', lastSyncAt: null }
  })
}

/** 設定の「今すぐ同期」を押し、同期が終わるのを待つ */
async function syncNow(page: Page) {
  await page.goto('#/settings')
  const button = syncSection(page).getByRole('button', { name: '今すぐ同期', exact: true })
  await expect(button).toBeEnabled({ timeout: 20_000 })
  const before = (await savedStatus(page)).lastSyncAt
  await button.click()
  await expect
    .poll(async () => {
      const s = await savedStatus(page)
      return s.phase === 'idle' && s.lastSyncAt !== before
    }, { timeout: 20_000 })
    .toBe(true)
}

/** 同期を繰り返して、ほかの端末の変更が届くのを待つ（届くまでの間に、ほかの端末が送り終えていない場合もあるため） */
async function syncUntil(page: Page, check: () => Promise<void>) {
  await expect(async () => {
    await syncNow(page)
    await check()
  }).toPass({ timeout: 45_000 })
}

/** 年表のカード */
const card = (page: Page, title: string): Locator => page.locator('[data-memory-id]').filter({ hasText: title })

async function expectOnTimeline(page: Page, title: string, count = 1) {
  await page.goto('./')
  await expect(card(page, title)).toHaveCount(count, { timeout: 2_000 })
}

const titleInput = (page: Page) => page.getByPlaceholder('例：入学式の帰り道')
const bodyInput = (page: Page) => page.getByPlaceholder('そのとき何があったか、どんな気持ちだったか')

/** この端末の DB にある思い出のタイトル */
async function memoryTitle(page: Page, id: string): Promise<string | undefined> {
  return page.evaluate(async (memoryId) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('fondant-step')
      r.onsuccess = () => resolve(r.result)
      r.onerror = () => reject(r.error)
    })
    const row = await new Promise<{ title: string } | undefined>((resolve, reject) => {
      const req = db.transaction('memories').objectStore('memories').get(memoryId)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    db.close()
    return row?.title
  }, id)
}

/**
 * 画面を離れずに、裏で行われる同期で思い出が変わるのを待つ
 * （3分ごとの同期を待つ代わりに、オンラインに戻ったときの同期を起こす）
 */
async function waitForBackgroundSync(page: Page, memoryId: string, title: string) {
  await expect(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => memoryTitle(page, memoryId), { timeout: 5_000 }).toBe(title)
  }).toPass({ timeout: 45_000 })
}

/** 思い出に写真を1枚追加する */
async function addPhoto(page: Page, memoryId: string, hue: number) {
  await page.goto(`#/memory/${memoryId}/edit`)
  const image = await makeJpeg(page, hue, 1200, 900)
  await page.locator('input[type=file][accept="image/*"]').setInputFiles([{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: image }])
  await expect(page.locator('ul[class*="grid"] li')).toHaveCount(1)
  await page.getByRole('button', { name: '保存する' }).click()
  await expect(page.getByRole('button', { name: /写真 \d を大きく表示/ })).toHaveCount(1)
}

/** 2台をつなぎ、PC で同期を始めて iPhone を加える（それぞれ同期の前に記録が1件ずつある） */
async function startPair(browser: Browser, baseURL: string | undefined, google: FakeGoogle) {
  const pc = await openDevice(browser, baseURL, google, 'pc')
  const phone = await openDevice(browser, baseURL, google, 'phone')
  const pcMemory = await createMemory(pc, { title: 'PCで書いた思い出', date: { p: 'month', y: 2019, m: 4 }, song: 'PCで登録した曲' })
  await addPhoto(pc, pcMemory, 200)
  await createMemory(phone, { title: 'iPhoneで書いた思い出', date: { p: 'year', y: 2021 }, song: 'iPhoneで登録した曲' })

  // ── PC：Google とつなぎ、合言葉を決めて同期を始める ──
  await linkGoogle(pc, google)
  const pcSync = syncSection(pc)
  await expect(pcSync.getByText(`${google.email} とつながりました。`, { exact: false })).toBeVisible()
  await expect(pcSync.getByText('合言葉を忘れると、ドライブの同期データは誰にも読めなくなります', { exact: false })).toBeVisible()
  // 合言葉が短い・確認が一致しないときは始めない
  await pcSync.getByLabel('合言葉（8文字以上）').fill('みじかい')
  await pcSync.getByLabel('合言葉（確認のため、もう一度）').fill('みじかい')
  await pcSync.getByRole('button', { name: '合言葉を決めて同期を始める' }).click()
  await expect(pcSync.getByText('合言葉は8文字以上にしてください。')).toBeVisible()
  await pcSync.getByLabel('合言葉（8文字以上）').fill(PASSPHRASE)
  await pcSync.getByLabel('合言葉（確認のため、もう一度）').fill(`${PASSPHRASE}!`)
  await pcSync.getByRole('button', { name: '合言葉を決めて同期を始める' }).click()
  await expect(pcSync.getByText('確認のために入れた合言葉が一致しません。')).toBeVisible()
  await pcSync.getByLabel('合言葉（確認のため、もう一度）').fill(PASSPHRASE)
  await pcSync.getByRole('button', { name: '合言葉を決めて同期を始める' }).click()
  await expect(pc.getByText('同期を始めました')).toBeVisible({ timeout: 20_000 })
  await expect(pcSync.getByText(/^最後の同期：\d{1,2}:\d{2}$/)).toBeVisible({ timeout: 20_000 })
  await expect(pcSync.getByText(`Google アカウント：${google.email}`)).toBeVisible()
  await expect(pcSync.getByText('この端末（Windows のパソコン）')).toBeVisible()
  await expect(indicator(pc)).toHaveAccessibleName(/^同期：同期済み \d{1,2}:\d{2}$/)

  // ── iPhone：同じアカウントでつなぎ、PC で決めた合言葉を入れる ──
  await linkGoogle(phone, google)
  const phoneSync = syncSection(phone)
  await expect(phoneSync.getByText('ほかの端末で同期が始まっています。その端末で決めた合言葉を入れてください。', { exact: false })).toBeVisible()
  await expect(indicator(phone)).toHaveAccessibleName('同期：合言葉を入れてください')
  await phoneSync.getByLabel('合言葉', { exact: true }).fill('ちがう合言葉です')
  await phoneSync.getByRole('button', { name: '同期を始める', exact: true }).click()
  await expect(phoneSync.getByText('合言葉が違います。', { exact: false })).toBeVisible({ timeout: 20_000 })
  await phoneSync.getByLabel('合言葉', { exact: true }).fill(PASSPHRASE)
  await phoneSync.getByRole('button', { name: '同期を始める', exact: true }).click()
  await expect(phone.getByText('同期を始めました')).toBeVisible({ timeout: 20_000 })
  await expect(phoneSync.getByText(/^最後の同期：\d{1,2}:\d{2}$/)).toBeVisible({ timeout: 30_000 })
  await expect(indicator(phone)).toHaveAccessibleName(/^同期：同期済み \d{1,2}:\d{2}$/)
  return { pc, phone, pcMemory }
}

test('2台の端末で記録・写真・削除・元に戻すがそろう（ドライブには暗号化して保存）', async ({ browser, baseURL }) => {
  const google = new FakeGoogle()
  const { pc, phone } = await startPair(browser, baseURL, google)

  // iPhone には PC の記録（写真も）が届き、自分の記録も残る
  await expectOnTimeline(phone, 'PCで書いた思い出')
  await expectOnTimeline(phone, 'iPhoneで書いた思い出')
  await card(phone, 'PCで書いた思い出').getByRole('link').first().click()
  await expect(phone.getByRole('button', { name: /写真 1 を大きく表示/ })).toBeVisible()
  await expect(phone.locator('img[src^="blob:"]').first()).toBeVisible()
  await phone.goto('#/settings')
  await expect(syncSection(phone).getByText('Windows のパソコン')).toBeVisible()

  // PC にも iPhone の記録が届く
  await syncUntil(pc, () => expectOnTimeline(pc, 'iPhoneで書いた思い出'))
  await pc.goto('#/settings')
  await expect(syncSection(pc).getByText('iPhone', { exact: true })).toBeVisible()

  // ドライブ（模擬）には、アプリ専用の場所に、暗号化したファイルだけがある
  expect(google.filesNamed('fs1-vault').length).toBe(1)
  expect(google.filesNamed('fs1-state-').length).toBe(2)
  expect(google.filesNamed('fs1-photo-').length).toBe(1)
  for (const file of google.files.values()) {
    expect(file.parents).toEqual(['appDataFolder'])
    const text = file.body.toString('utf8')
    for (const plain of ['PCで書いた思い出', 'iPhoneで書いた思い出', 'PCで登録した曲', PASSPHRASE, 'JFIF']) expect(text).not.toContain(plain)
  }

  // ── iPhone で削除する：確認の文で、ほかの端末からも削除されることを伝える ──
  await phone.goto('./')
  await card(phone, 'PCで書いた思い出').getByRole('link').first().click()
  await phone.getByRole('button', { name: 'この思い出を削除' }).click()
  const dialog = phone.getByRole('alertdialog')
  await expect(dialog.getByText('同期しているほかの端末からも削除されます。', { exact: false })).toBeVisible()
  await dialog.getByRole('button', { name: '削除する' }).click()
  await expect(phone.getByRole('status').getByRole('button', { name: '元に戻す' })).toBeVisible()
  await syncNow(phone)

  // PC からも消え、PC の「最近削除した記録」に「ほかの端末で削除されました」として残る
  await syncUntil(pc, () => expectOnTimeline(pc, 'PCで書いた思い出', 0))
  await pc.goto('#/settings')
  const trash = pc.locator('#trash')
  const entry = trash.getByRole('listitem').filter({ hasText: 'PCで書いた思い出' })
  await expect(entry).toContainText('ほかの端末で削除されました')
  await expect(entry).toContainText('写真1枚')
  await expect(trash.getByText('元に戻すと、同期しているほかの端末にも戻ります。')).toBeVisible()

  // PC で元に戻すと、iPhone にも（写真ごと）戻る
  await entry.getByRole('button', { name: '元に戻す' }).click()
  await expect(pc.getByText('「PCで書いた思い出」を元に戻しました')).toBeVisible()
  await expectOnTimeline(pc, 'PCで書いた思い出')
  await syncNow(pc)
  await syncUntil(phone, () => expectOnTimeline(phone, 'PCで書いた思い出'))
  await card(phone, 'PCで書いた思い出').getByRole('link').first().click()
  await expect(phone.locator('img[src^="blob:"]').first()).toBeVisible()
})

test('同じ思い出を2台で編集したとき：別の項目は合わせ、同じ項目は上書きを確認して前の内容を残す', async ({ browser, baseURL }) => {
  const google = new FakeGoogle()
  const { pc, phone, pcMemory } = await startPair(browser, baseURL, google)
  const pane = pc.getByRole('region', { name: '詳細' })

  // ① 別の項目：PC で編集画面を開いたまま、iPhone でタイトルを変える
  await pc.goto(`#/memory/${pcMemory}/edit`)
  await expect(bodyInput(pc)).toBeVisible()
  await phone.goto(`#/memory/${pcMemory}/edit`)
  await titleInput(phone).fill('iPhoneで直したタイトル')
  await phone.getByRole('button', { name: '保存する' }).click()
  await expect(phone.getByRole('heading', { name: 'iPhoneで直したタイトル' })).toBeVisible()
  await syncNow(phone)

  // PC は編集画面のまま、裏の同期で iPhone の変更が届く。入力中の画面は、開いたときの内容のまま
  await waitForBackgroundSync(pc, pcMemory, 'iPhoneで直したタイトル')
  await expect(titleInput(pc)).toHaveValue('PCで書いた思い出')
  // 文章だけ書いて保存すると、タイトルは iPhone の変更を残す
  await bodyInput(pc).fill('PCで書いた文章')
  await pc.getByRole('button', { name: '保存する' }).click()
  await expect(pc.getByText('保存しました（ほかの端末での変更も合わせました）')).toBeVisible()
  await expect(pane.getByRole('heading', { name: 'iPhoneで直したタイトル' })).toBeVisible()
  await expect(pane.getByText('PCで書いた文章')).toBeVisible()

  // ② 同じ項目：PC の変更を iPhone に届けてから、PC で編集画面を開いたまま、iPhone でもう一度タイトルを変える
  await syncNow(pc)
  await syncUntil(phone, async () => {
    await phone.goto(`#/memory/${pcMemory}`)
    await expect(phone.getByText('PCで書いた文章')).toBeVisible({ timeout: 2_000 })
  })
  await pc.goto(`#/memory/${pcMemory}/edit`)
  await expect(titleInput(pc)).toHaveValue('iPhoneで直したタイトル')
  await phone.getByRole('link', { name: '編集' }).click()
  await titleInput(phone).fill('iPhoneで2回目に直したタイトル')
  await phone.getByRole('button', { name: '保存する' }).click()
  await expect(phone.getByRole('heading', { name: 'iPhoneで2回目に直したタイトル' })).toBeVisible()
  await syncNow(phone)
  await waitForBackgroundSync(pc, pcMemory, 'iPhoneで2回目に直したタイトル')

  await titleInput(pc).fill('PCで直したタイトル')
  await pc.getByRole('button', { name: '保存する' }).click()
  const conflict = pc.getByRole('alertdialog')
  await expect(conflict.getByText('この思い出は、ほかの端末で変更されています')).toBeVisible()
  await expect(conflict).toContainText('次の項目が変更されました：タイトル')
  await expect(conflict).toContainText('「以前の内容」に30日間残ります')
  // 「保存しない」では保存せず、入力はそのまま
  await conflict.getByRole('button', { name: '保存しない' }).click()
  await expect(conflict).toBeHidden()
  await expect(titleInput(pc)).toHaveValue('PCで直したタイトル')
  expect(await memoryTitle(pc, pcMemory)).toBe('iPhoneで2回目に直したタイトル')
  // 上書きして保存
  await pc.getByRole('button', { name: '保存する' }).click()
  await conflict.getByRole('button', { name: '上書きして保存' }).click()
  await expect(pane.getByRole('heading', { name: 'PCで直したタイトル' })).toBeVisible()

  // 上書きする前の内容（iPhone で直したタイトル）は「以前の内容」に残る
  await pc.goto('#/settings')
  const item = pc.locator('#history').getByRole('listitem').filter({ hasText: '編集画面で上書きする前の内容' })
  await expect(item).toContainText('iPhoneで2回目に直したタイトル')

  // 上書きした内容は iPhone にも届く
  await syncNow(pc)
  await syncUntil(phone, async () => {
    await phone.goto(`#/memory/${pcMemory}`)
    await expect(phone.getByRole('heading', { name: 'PCで直したタイトル' })).toBeVisible({ timeout: 2_000 })
  })
})

test('つなぐのをやめる・Google で拒否したとき・同期をやめたときの表示', async ({ browser, baseURL }) => {
  const google = new FakeGoogle()
  const pc = await openDevice(browser, baseURL, google, 'pc')
  await pc.goto('#/settings')
  const sync = syncSection(pc)
  // 同期を使っていないときは、左のメニューに同期の表示を出さない
  await expect(indicator(pc)).toHaveCount(0)

  // コードを出してからやめる
  await sync.getByRole('button', { name: 'Google ドライブとつなぐ' }).click()
  await expect(sync.getByText(/^[A-Z]{4}-[A-Z]{4}$/)).toBeVisible()
  await sync.getByRole('button', { name: 'やめる', exact: true }).click()
  await expect(sync.getByRole('button', { name: 'Google ドライブとつなぐ' })).toBeVisible()

  // Google の画面で拒否した
  await sync.getByRole('button', { name: 'Google ドライブとつなぐ' }).click()
  const code = sync.getByText(/^[A-Z]{4}-[A-Z]{4}$/)
  await expect(code).toBeVisible()
  google.deny((await code.innerText()).trim())
  await pc.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(sync.getByText('Google の画面で許可されませんでした。', { exact: false })).toBeVisible()

  // もう一度つなぐ途中でアプリを開き直しても、続きから確かめる
  await sync.getByRole('button', { name: 'もう一度つなぐ' }).click()
  const again = sync.getByText(/^[A-Z]{4}-[A-Z]{4}$/)
  await expect(again).toBeVisible()
  const userCode = (await again.innerText()).trim()
  await pc.reload()
  await expect(sync.getByText(userCode)).toBeVisible()
  google.approve(userCode)
  await pc.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(sync.getByRole('button', { name: '合言葉を決めて同期を始める' })).toBeVisible()
  await expect(indicator(pc)).toHaveAccessibleName('同期：合言葉を決めてください')

  // 合言葉を決める前にやめる（つながりを解除する）
  await sync.getByRole('button', { name: 'やめる（Google とのつながりを解除する）' }).click()
  await pc.getByRole('alertdialog').getByRole('button', { name: '解除する', exact: true }).click()
  await expect(pc.getByText('Google とのつながりを解除しました')).toBeVisible()
  await expect(sync.getByRole('button', { name: 'Google ドライブとつなぐ' })).toBeVisible()
  await expect(indicator(pc)).toHaveCount(0)

  // 同期を始めてから、この端末の同期をやめる：ドライブのこの端末のファイルを消す
  await linkGoogle(pc, google)
  await sync.getByLabel('合言葉（8文字以上）').fill(PASSPHRASE)
  await sync.getByLabel('合言葉（確認のため、もう一度）').fill(PASSPHRASE)
  await sync.getByRole('button', { name: '合言葉を決めて同期を始める' }).click()
  await expect(sync.getByText(/^最後の同期：\d{1,2}:\d{2}$/)).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => google.filesNamed('fs1-state-').length).toBe(1)
  await sync.getByRole('button', { name: 'この端末の同期をやめる' }).click()
  await pc.getByRole('alertdialog').getByRole('button', { name: '同期をやめる', exact: true }).click()
  await expect(pc.getByText('この端末の同期をやめました')).toBeVisible()
  await expect(sync.getByRole('button', { name: 'Google ドライブとつなぐ' })).toBeVisible()
  expect(google.filesNamed('fs1-state-').length).toBe(0)
  expect(google.filesNamed('fs1-vault').length).toBe(1)
})
