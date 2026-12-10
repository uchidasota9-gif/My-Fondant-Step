import '@fontsource/cormorant-garamond/latin-300.css'
import '@fontsource/cormorant-garamond/latin-500.css'
import '@fontsource/cormorant-garamond/latin-500-italic.css'
// 本文・タイトルの和文書体（使った文字の範囲だけが読み込まれる）
import '@fontsource/zen-old-mincho/400.css'
import '@fontsource/zen-old-mincho/700.css'
import './ui/styles/global.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { db } from './db/db'
import { cleanupOrphans } from './db/repo'
import { purgeExpired } from './db/trash'
import { seasonOfDate } from './domain/fuzzyDate'
import { SYNC_AVAILABLE } from './sync/config'
import { App } from './ui/App'

// 季節テーマの初期値（設定の読み込み前に色が切り替わるのを防ぐ）
document.documentElement.dataset.season = seasonOfDate()

// 起動時の点検：途中で中断された復元などで残った不要なデータと、30日を過ぎた
// 「最近削除した記録」「以前の内容」を掃除する。そのあとで同期のしくみを読み込んで始める
// （同期を使える版だけ。起動を軽くするため、同期のしくみは最初の読み込みに含めない）
purgeExpired(db)
  .catch(() => 0)
  .then(() => cleanupOrphans(db))
  .catch(() => {
    /* 点検に失敗しても利用は続けられる */
  })
  .then(async () => {
    if (SYNC_AVAILABLE) await (await import('./sync/runtime')).startSync()
  })
  .catch(() => {
    /* 同期を始められなくても、端末内の記録は使える */
  })

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
