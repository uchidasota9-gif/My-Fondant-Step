import { describe, expect, it } from 'vitest'
import { mergeEdit } from './editMerge'

interface Form {
  title: string
  body: string
  songs: { musicId: string }[]
  date: { y: number; m?: number }
}

const FIELDS = ['title', 'body', 'songs', 'date'] as const
const base: Form = { title: '入学式', body: '桜', songs: [{ musicId: 'a' }], date: { y: 2024, m: 4 } }

describe('編集画面の保存：ほかでの変更との合わせ方', () => {
  it('ほかで変わっていなければ、入力どおり', () => {
    const mine = { ...base, title: '入学式の日' }
    expect(mergeEdit(base, base, mine, FIELDS)).toEqual({ merged: mine, conflicts: [], changedElsewhere: [] })
  })

  it('違う項目どうしなら、両方の変更を残す', () => {
    const current = { ...base, body: '桜がきれいだった（iPhone で追記）' }
    const mine = { ...base, title: '入学式の日' }
    const r = mergeEdit(base, current, mine, FIELDS)
    expect(r.merged).toEqual({ ...base, title: '入学式の日', body: '桜がきれいだった（iPhone で追記）' })
    expect(r.conflicts).toEqual([])
    expect(r.changedElsewhere).toEqual(['body'])
  })

  it('同じ項目を違う内容に変えていたら重なりとし、入力の内容を使う', () => {
    const current = { ...base, title: '入学式（iPhone）', date: { y: 2024, m: 5 } }
    const mine = { ...base, title: '入学式（PC）', songs: [{ musicId: 'b' }] }
    const r = mergeEdit(base, current, mine, FIELDS)
    expect(r.conflicts).toEqual(['title'])
    expect(r.changedElsewhere).toEqual(['title', 'date'])
    expect(r.merged).toEqual({ ...base, title: '入学式（PC）', songs: [{ musicId: 'b' }], date: { y: 2024, m: 5 } })
  })

  it('同じ項目を同じ内容に変えていたら、重なりにしない', () => {
    const current = { ...base, songs: [{ musicId: 'a' }, { musicId: 'c' }] }
    const mine = { ...base, songs: [{ musicId: 'a' }, { musicId: 'c' }] }
    const r = mergeEdit(base, current, mine, FIELDS)
    expect(r.conflicts).toEqual([])
    expect(r.merged).toEqual(current)
  })

  it('キーの順番や undefined の項目の違いは、違いとみなさない', () => {
    const current = { ...base, date: { m: 4, y: 2024 } }
    const mine = { ...base, date: { y: 2024, m: 4, d: undefined } as Form['date'] }
    const r = mergeEdit(base, current, mine, FIELDS)
    expect(r).toMatchObject({ conflicts: [], changedElsewhere: [] })
  })
})
