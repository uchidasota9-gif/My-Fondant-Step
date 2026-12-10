/** ビルド時に埋め込む設定（GitHub の Variables から。.env は使わない） */
interface ImportMetaEnv {
  /** Google の OAuth クライアント ID（なければ同期の項目を出さない） */
  readonly VITE_GOOGLE_CLIENT_ID?: string
  /** Google の OAuth クライアントシークレット（デバイスフローでは公開される前提の値） */
  readonly VITE_GOOGLE_CLIENT_SECRET?: string
  /** ドライブのファイル名の頭（公開版 fs1、試験版 fs1test） */
  readonly VITE_SYNC_NS?: string
  /** 端末内データベースの名前（試験版は公開版と分ける） */
  readonly VITE_DB_NAME?: string
  /** 'test' なら試験版として表示する */
  readonly VITE_FLAVOR?: string
}
