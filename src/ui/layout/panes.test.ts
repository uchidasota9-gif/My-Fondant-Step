import { describe, expect, it } from 'vitest'
import { defaultListFor, type HistoryEntry, isEditorPath, isOpenIn, memoryIdOf, paneBackSteps, paneOf, sectionOf } from './panes'

describe('PC の画面：各画面の表示場所', () => {
  it('一覧の画面は中央に出す', () => {
    for (const p of ['/', '/songs', '/groups', '/search', '/songs/']) expect(paneOf(p)).toBe('list')
  })

  it('詳細・編集・新規作成は右側に出す', () => {
    for (const p of [
      '/memory/new',
      '/memory/abc',
      '/memory/abc/edit',
      '/songs/u1',
      '/songs/folders/f1',
      '/groups/new',
      '/groups/g1',
      '/groups/g1/edit',
    ])
      expect(paneOf(p)).toBe('detail')
  })

  it('設定・曲の一斉登録・見つからない画面は広い1枚にする', () => {
    for (const p of ['/settings', '/songs/import', '/nothing', '/memory/a/b/c']) expect(paneOf(p)).toBe('wide')
  })

  it('詳細を直接開いたときは、その区分の一覧を中央に出す', () => {
    expect(defaultListFor('/memory/abc')).toBe('/')
    expect(defaultListFor('/songs/u1')).toBe('/songs')
    expect(defaultListFor('/songs/folders/f1')).toBe('/songs')
    expect(defaultListFor('/groups/g1/edit')).toBe('/groups')
  })

  it('左のメニューの区分', () => {
    expect(sectionOf('/')).toBe('timeline')
    expect(sectionOf('/songs')).toBe('songs')
    expect(sectionOf('/groups')).toBe('groups')
    expect(sectionOf('/search')).toBe('search')
  })

  it('右側に開いている思い出と項目を判定する', () => {
    expect(memoryIdOf('/memory/abc')).toBe('abc')
    expect(memoryIdOf('/memory/abc/edit')).toBe('abc')
    expect(memoryIdOf('/memory/new')).toBeNull()
    expect(memoryIdOf('/songs/u1')).toBeNull()
    expect(memoryIdOf(null)).toBeNull()
    expect(isOpenIn('/groups/g1/edit', '/groups/g1')).toBe(true)
    expect(isOpenIn('/groups/g10', '/groups/g1')).toBe(false)
    expect(isOpenIn(null, '/groups/g1')).toBe(false)
  })

  it('入力・編集の画面を判定する', () => {
    for (const p of ['/memory/new', '/memory/abc/edit', '/groups/new', '/groups/g1/edit']) expect(isEditorPath(p)).toBe(true)
    for (const p of ['/memory/abc', '/songs/u1', '/songs/folders/f1', '/groups/g1', '/']) expect(isEditorPath(p)).toBe(false)
  })
})

describe('PC の画面：右側の「戻る」', () => {
  /** [key, URL, 1つ前の key] の並びから履歴を作る */
  const history = (...items: [string, string, string | null][]) =>
    new Map<string, HistoryEntry>(items.map(([key, pathname, prev]) => [key, { pathname, prev }]))

  it('一覧から開いた詳細には「戻る」を出さない', () => {
    const h = history(['a', '/', null], ['b', '/memory/m1', 'a'])
    expect(paneBackSteps(h, 'b')).toBe(0)
  })

  it('右側で別の詳細から移ってきたときは、その詳細へ戻る', () => {
    const h = history(['a', '/songs', null], ['b', '/songs/u1', 'a'], ['c', '/memory/m1', 'b'])
    expect(paneBackSteps(h, 'c')).toBe(1)
  })

  it('保存して同じ画面が続いた履歴は飛ばす', () => {
    // 曲 → 思い出 → 編集 → 保存（編集画面を思い出の画面に置き換え）
    const h = history(['a', '/songs/u1', null], ['b', '/memory/m1', 'a'], ['c', '/memory/m1', 'b'])
    expect(paneBackSteps(h, 'c')).toBe(2)
    // 一覧 → 思い出 → 編集 → 保存
    const h2 = history(['a', '/', null], ['b', '/memory/m1', 'a'], ['c', '/memory/m1', 'b'])
    expect(paneBackSteps(h2, 'c')).toBe(0)
  })

  it('1つ前がわからない（ページを開き直した）ときは出さない', () => {
    expect(paneBackSteps(history(['b', '/memory/m1', null]), 'b')).toBe(0)
    expect(paneBackSteps(history(['b', '/memory/m1', 'gone']), 'b')).toBe(0)
    expect(paneBackSteps(history(), 'x')).toBe(0)
  })
})
