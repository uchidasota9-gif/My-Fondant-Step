/**
 * 内容の比較用のハッシュ（同期の変更検出・編集画面の上書き確認に使う）。
 * 暗号用ではない。キーの並び順に依存しない文字列にしてから、2つの種で 53bit ずつ計算する。
 */

/** キー順に依存しない比較用の文字列（undefined の項目は無視する） */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return `{${Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/** cyrb53（パブリックドメインの高速なハッシュ） */
function cyrb53(str: string, seed: number): number {
  let h1 = 0xdeadbeef ^ seed
  let h2 = 0x41c6ce57 ^ seed
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507)
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507)
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return 4294967296 * (2097151 & h2) + (h1 >>> 0)
}

/** 内容のハッシュ（同じ内容なら、どの端末でも同じ値になる） */
export function contentHash(value: unknown): string {
  const text = stableStringify(value)
  return `${cyrb53(text, 1).toString(36)}.${cyrb53(text, 2).toString(36)}`
}
