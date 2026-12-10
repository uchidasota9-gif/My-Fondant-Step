/**
 * 試験版：公開する前の機能を、実際の端末で試すための版（公開版の /test/ に置く）。
 * 端末内のデータベースもドライブの同期ファイルも公開版と分けるので、公開版の記録には触れない。
 */
export const IS_TEST_VERSION = import.meta.env.VITE_FLAVOR?.trim() === 'test'
