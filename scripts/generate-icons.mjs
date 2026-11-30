// public/favicon.svg から PWA・ホーム画面用の PNG アイコンを作る（開発時に一度だけ実行）
// 使い方: node scripts/generate-icons.mjs
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'

const svg = await readFile(new URL('../public/favicon.svg', import.meta.url), 'utf8')
const targets = [
  { file: 'pwa-192x192.png', size: 192, pad: 0 },
  { file: 'pwa-512x512.png', size: 512, pad: 0 },
  { file: 'apple-touch-icon-180x180.png', size: 180, pad: 0 },
  // マスク可能アイコンは安全領域（中央80%）に収める
  { file: 'maskable-icon-512x512.png', size: 512, pad: 0.12 },
]
const browser = await chromium.launch()
const page = await browser.newPage()
for (const t of targets) {
  const inner = Math.round(t.size * (1 - t.pad * 2))
  await page.setViewportSize({ width: t.size, height: t.size })
  await page.setContent(
    `<html><body style="margin:0;background:#fff;display:grid;place-items:center;width:${t.size}px;height:${t.size}px">` +
      svg.replace('<svg ', `<svg width="${inner}" height="${inner}" `) +
      '</body></html>',
  )
  await page.screenshot({ path: new URL(`../public/${t.file}`, import.meta.url).pathname, omitBackground: false })
  console.log('wrote', t.file)
}
await browser.close()
