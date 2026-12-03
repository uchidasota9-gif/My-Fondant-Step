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
import { seasonOfDate } from './domain/fuzzyDate'
import { App } from './ui/App'

// 季節テーマの初期値（設定の読み込み前に色が切り替わるのを防ぐ）
document.documentElement.dataset.season = seasonOfDate()

// 起動時の点検：途中で中断された復元などで残った不要なデータを掃除する
cleanupOrphans(db).catch(() => {
  /* 点検に失敗しても利用は続けられる */
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
