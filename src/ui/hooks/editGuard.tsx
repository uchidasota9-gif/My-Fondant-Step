/**
 * 編集画面の保存の前に、編集を始めたあとにほかの端末（または別の画面）で変わった内容と比べる。
 * 入力で変えていない項目は、ほかでの変更を残す。同じ項目が両方で変わっていたら、上書きするか確認する
 * （上書きする場合、いまの内容は「以前の内容」に30日間残す）。
 */
import { useCallback } from 'react'
import { KEEP_DAYS } from '../../db/trash'
import { mergeEdit } from '../../domain/editMerge'
import { useFeedback } from '../components/Feedback'

export interface EditCheck<F> {
  /** 保存する内容 */
  input: F
  /** いまの内容を「以前の内容」に残してから保存する */
  overwrite: boolean
  /** ほかでの変更を合わせた */
  mergedElsewhere: boolean
}

export function useEditCheck() {
  const { confirm } = useFeedback()
  return useCallback(
    async <F extends object>(args: {
      /** 「思い出」「グループ」 */
      what: string
      base: F
      current: F
      mine: F
      labels: { [K in keyof F]?: string }
      /** 比べる前にそろえる（なくなった曲・写真を外す、並びをそろえるなど） */
      normalize: (f: F) => F
    }): Promise<EditCheck<F> | null> => {
      const fields = Object.keys(args.labels) as (keyof F)[]
      const result = mergeEdit(args.normalize(args.base), args.normalize(args.current), args.normalize(args.mine), fields)
      const label = (k: keyof F) => args.labels[k] ?? String(k)
      if (result.conflicts.length) {
        const kept = result.changedElsewhere.filter((k) => !result.conflicts.includes(k))
        const ok = await confirm({
          title: `この${args.what}は、ほかの端末で変更されています`,
          message: (
            <>
              <p>
                編集を始めたあとに、ほかの端末（または別の画面）で次の項目が変更されました：{result.conflicts.map(label).join('・')}
              </p>
              <p>
                上書きして保存すると、これらの項目は入力した内容になります。いまの内容（ほかの端末で変更された内容）は、設定の「以前の内容」に{KEEP_DAYS}日間残ります。
              </p>
              {kept.length > 0 && <p>ほかの項目（{kept.map(label).join('・')}）は、ほかの端末での変更を残して保存します。</p>}
            </>
          ),
          confirmLabel: '上書きして保存',
          cancelLabel: '保存しない',
          danger: true,
        })
        if (!ok) return null
      }
      return { input: result.merged, overwrite: result.conflicts.length > 0, mergedElsewhere: result.changedElsewhere.length > 0 }
    },
    [confirm],
  )
}
