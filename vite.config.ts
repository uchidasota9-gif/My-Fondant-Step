import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

/**
 * 試験版（公開前のブランチを、公開版の「/test/」に置く版）か。
 * 試験版はアプリ名に「試験版」を付け、ホーム画面に追加しても公開版と見分けられるようにする。
 */
const testVersion = process.env.VITE_FLAVOR?.trim() === 'test'
const APP_NAME = testVersion ? 'Fondant Step 試験版' : 'Fondant Step'
const SHORT_NAME = testVersion ? 'FS 試験版' : 'Fondant Step'

/**
 * 本番ビルドにだけ Content-Security-Policy を埋め込む。
 * （開発サーバーは HMR のためにインラインスクリプトや WebSocket を使うので対象外）
 * GitHub Pages ではレスポンスヘッダーを設定できないため meta タグで指定する。
 */
function contentSecurityPolicy(): Plugin {
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    // ジャケット画像は Apple の配信元から表示のみ行う。写真は端末内の blob: URL。
    "img-src 'self' blob: data: https://*.mzstatic.com",
    // 外部通信は曲検索（iTunes）、曲の一斉登録でのプレイリスト読み込み（YouTube Data API）、
    // 同期（Google へのログイン oauth2.googleapis.com と Google ドライブ www.googleapis.com）のみ。
    "connect-src 'self' https://itunes.apple.com https://www.googleapis.com https://oauth2.googleapis.com",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
  ].join('; ')
  return {
    name: 'fondant-step-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(
        '<!-- CSP -->',
        `<meta http-equiv="Content-Security-Policy" content="${policy}" />`,
      )
    },
  }
}

/** ページの題名と、ホーム画面に追加したときの名前（試験版だけ変える） */
function appName(): Plugin {
  return {
    name: 'fondant-step-app-name',
    transformIndexHtml(html) {
      if (!testVersion) return html
      const title = '<title>Fondant Step</title>'
      const appleTitle = '<meta name="apple-mobile-web-app-title" content="Fondant Step" />'
      if (!html.includes(title) || !html.includes(appleTitle)) throw new Error('index.html に試験版の名前を入れられませんでした')
      return html
        .replace(title, `<title>${APP_NAME}</title>`)
        .replace(appleTitle, `<meta name="apple-mobile-web-app-title" content="${SHORT_NAME}" />`)
    },
  }
}

// GitHub Pages の「/リポジトリ名/」配下でも動くよう、相対パスで出力する。
export default defineConfig({
  base: './',
  plugins: [
    react(),
    contentSecurityPolicy(),
    appName(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['favicon.svg', 'apple-touch-icon-180x180.png'],
      manifest: {
        name: APP_NAME,
        short_name: SHORT_NAME,
        description: '音楽と思い出の時間軸アーカイブ',
        lang: 'ja',
        start_url: './',
        scope: './',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#ffffff',
        theme_color: '#ffffff',
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          {
            src: 'maskable-icon-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,webmanifest}'],
        // 和文書体は文字の範囲ごとに分割された多数のファイルなので、事前には保存しない
        globIgnores: ['**/zen-old-mincho-*'],
        navigateFallback: 'index.html',
        // 公開版は、同じ場所の「/test/」に置く試験版のページを横取りしない（試験版は自分の仕組みで動く）
        navigateFallbackDenylist: testVersion ? [] : [/\/test(\/|$)/],
        runtimeCaching: [
          {
            // 実際に使った文字の範囲の書体ファイルだけを、表示したときに端末へ保存する
            urlPattern: ({ url }) => url.pathname.includes('/assets/zen-old-mincho-') && url.pathname.endsWith('.woff2'),
            handler: 'CacheFirst',
            options: { cacheName: 'fondant-step-fonts', expiration: { maxEntries: 300 } },
          },
          // 外部（iTunes・ジャケット画像）はキャッシュしない（Apple の条件に従い保存しない）。
        ],
      },
    }),
  ],
  build: {
    target: 'es2022',
    sourcemap: false,
    // React・ルーター・Dexie を含む初期チャンク（gzip 約170KB）。PWA で端末に保存される
    chunkSizeWarningLimit: 600,
    // 書体ファイルは小さくても CSS に埋め込まない（CSP の font-src 'self' で data: を許可しないため）
    assetsInlineLimit: (filePath: string) => (/\.(woff2?|ttf|otf)$/.test(filePath) ? false : undefined),
  },
})
