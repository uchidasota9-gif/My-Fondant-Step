/**
 * 編集画面の保存で、編集を始めたあとにほかの端末（または別の画面）で変わった内容を消さないための比較。
 *
 * 編集を始めたときの内容（base）・いまの記録（current）・入力した内容（mine）を項目ごとに比べる。
 * - 入力で変えていない項目は、いまの記録の内容を使う（ほかでの変更を残す）
 * - 入力で変えた項目は、入力の内容を使う
 * - 同じ項目が、入力とほかの両方で違う内容に変わっていたら「重なった」とする（保存の前に確認する）
 */
import { stableStringify } from './hash'

export interface EditMerge<F> {
  /** 保存する内容 */
  merged: F
  /** 入力とほかの両方で、違う内容に変わった項目 */
  conflicts: (keyof F)[]
  /** 編集を始めたあとに、ほかで変わった項目 */
  changedElsewhere: (keyof F)[]
}

const same = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b)

export function mergeEdit<F extends object>(base: F, current: F, mine: F, fields: readonly (keyof F)[]): EditMerge<F> {
  const merged = { ...mine }
  const conflicts: (keyof F)[] = []
  const changedElsewhere: (keyof F)[] = []
  for (const key of fields) {
    const elsewhere = !same(current[key], base[key])
    if (elsewhere) changedElsewhere.push(key)
    if (same(mine[key], base[key])) merged[key] = current[key]
    else if (elsewhere && !same(mine[key], current[key])) conflicts.push(key)
  }
  return { merged, conflicts, changedElsewhere }
}
