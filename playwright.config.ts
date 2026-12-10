import { defineConfig } from '@playwright/test'
import { E2E_GOOGLE_CLIENT } from './e2e/fakeGoogle.ts'

/**
 * スマートフォン（iPhone 相当の画面・タッチ操作）での E2E テスト。
 * 本番ビルドをプレビューサーバーで配信して確認する。
 * ※ この環境には WebKit がないため Chromium のモバイル表示で検証する。
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 8_000 },
  fullyParallel: true,
  workers: 3,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:4173/',
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    serviceWorkers: 'block',
    trace: 'off',
  },
  webServer: {
    command: 'npm run build && npx vite preview --port 4173 --strictPort',
    // 同期の画面も確かめるため、模擬の Google の OAuth クライアントを埋め込んでビルドする（Google との通信はテストで模擬する）
    env: { VITE_GOOGLE_CLIENT_ID: E2E_GOOGLE_CLIENT.id, VITE_GOOGLE_CLIENT_SECRET: E2E_GOOGLE_CLIENT.secret },
    url: 'http://localhost:4173/',
    reuseExistingServer: false,
    timeout: 120_000,
  },
})
