# Fondant Step

音楽と思い出の時間軸アーカイブ（個人用）。

人生のさまざまな時期に聴いていた曲と、その時期の出来事を縦型のタイムラインに記録し、後から振り返るための Web アプリです。データはすべて端末の中（IndexedDB）に保存され、サーバーやアカウント登録は必要ありません。

設計の詳細は [docs/DESIGN.md](docs/DESIGN.md) を参照してください。

## 主な機能

- 縦型タイムライン（年ごとの見出し、冬は年の境目の帯、記録のない年は畳んで表示）
- 曖昧な日付：年月日・年月・季節・年・期間（端点ごとに精度が違ってよい）・「頃」
- 日付と表示位置の分離：期間内の位置調整、前後関係・同時期の指定、ロック
- 誤操作を防ぐ並び替え：並び替えモード＋専用ハンドル、離す前の移動先表示、範囲外は無効、確認、元に戻す
- 期間グループ：日付とは独立したまとまり。連続する記録は枠（最大2重）、離れた記録はラベル
- 記録は「タイトル・日付・曲」だけですぐに保存。文章・写真・グループなどはあとから「編集」で追加
- 曲：iTunes で検索して登録／手入力。思い出と多対多（各思い出に1曲以上）。曲を聴き始めた日は思い出ごとに記録
- 曲の一斉登録：YouTube（YouTube Music）のプレイリスト URL、または曲名の一覧の貼り付けから、iTunes で照合して候補を確認してから登録
- 「リリース日で入れる」：思い出の日付・聴き始めた日に、曲のリリース日を入力欄に入れる（確定は保存時）
- 写真：複数枚、代表写真、並び替え（長辺2048pxに縮小して保存、サムネイル自動生成）
- 全文検索と絞り込み（年・期間・季節・曲・アーティスト・グループ・場所・所属・学年）
- 代表曲のジャケットの色でカードや詳細ページを彩る。季節によるアクセントカラー（自動判定／手動設定）
- バックアップと復元（写真を含む ZIP。上書き／追加、検証、失敗しても既存データは変わらない）
- オフライン動作・ホーム画面への追加（PWA）

## iPhone での使い方

1. Safari で公開 URL を開く
2. 共有ボタン →「ホーム画面に追加」
3. ホーム画面のアイコンから使う

Safari のタブで開いたまま使うと、しばらく使わないうちに端末内のデータが消えることがあります。ホーム画面に追加して使い、**定期的に「設定 → バックアップ」で ZIP を「ファイル」アプリ（iCloud Drive など）に保存**してください。

公開 URL を変えると端末内のデータは引き継がれません。その場合はバックアップから復元します。

## 開発

```sh
npm install
npm run dev        # 開発サーバー
npm test           # 単体テスト（Vitest）
npm run e2e        # E2E テスト（Playwright、スマートフォン表示）
npm run build      # 本番ビルド（dist/）
npm run lint       # oxlint
```

### 構成

```
src/
  domain/    日付・配置・グループ枠・検索などのロジック（UI に依存しない。PC 版でも再利用）
  db/        IndexedDB（Dexie）のスキーマと読み書き
  backup/    バックアップ（ZIP）の作成・検証・復元
  services/  曲検索（iTunes Search API）・YouTube プレイリストの読み込み・画像処理
  ui/        スマートフォン版の画面と部品
e2e/         E2E テスト
docs/        設計書
```

データ構造を変更するときは `src/db/db.ts` の `SCHEMA_VERSION` を上げて移行処理を書き、バックアップ形式を変える場合は `src/backup/format.ts` の `BACKUP_FORMAT_VERSION` を上げてください。

## 公開（GitHub Pages）

`main` ブランチに push すると、GitHub Actions がテストとビルドを行い GitHub Pages に公開します（`.github/workflows/deploy.yml`）。初回のみ、リポジトリの Settings → Pages → Source を「GitHub Actions」にしてください。

## 外部サービスとプライバシー

- 曲検索には Apple の [iTunes Search API](https://performance-partners.apple.com/search-api) を使います。検索語は Apple に送信されます。
- Apple の利用条件に従い、検索で得たジャケット画像は表示に使うだけで、端末やバックアップには保存しません。自分で設定したジャケット画像は保存されます。
- 曲の一斉登録で YouTube のプレイリストを読み込むときだけ、Google の [YouTube Data API](https://developers.google.com/youtube/v3) を使います。API キーは自分で取得して設定します（無料）。キーは端末内にだけ保存され、バックアップには含まれません。
- 上記以外の外部通信はありません。Content-Security-Policy で通信先を制限しています。

## ライセンス表記（主な依存ライブラリ）

React（MIT）、React Router（MIT）、Dexie（Apache-2.0）、fflate（MIT）、zod（MIT）、vite-plugin-pwa（MIT）、Cormorant Garamond・Zen Old Mincho（SIL OFL 1.1）。
