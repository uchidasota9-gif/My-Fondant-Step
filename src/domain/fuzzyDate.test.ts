import { describe, expect, it } from 'vitest'
import {
  allowedInterval,
  autoKey,
  bandKey,
  bandYearOfKey,
  dateInterval,
  dayNumber,
  formatFuzzyDate,
  fromDayNumber,
  type FuzzyDate,
  seasonsOfInterval,
  validateFuzzyDate,
  yearOfKey,
  yearsOfInterval,
} from './fuzzyDate'

const day = (y: number, m: number, d: number): FuzzyDate => ({ start: { p: 'day', y, m, d } })

describe('dayNumber', () => {
  it('暦日と日数を相互に変換できる（うるう年・年末を含む）', () => {
    for (const [y, m, d] of [
      [2024, 2, 29],
      [2024, 12, 31],
      [1999, 1, 1],
      [2100, 3, 1],
    ]) {
      expect(fromDayNumber(dayNumber(y, m, d))).toEqual({ y, m, d })
    }
    expect(dayNumber(1970, 1, 1)).toBe(0)
  })
})

describe('区間', () => {
  it('日・月・年・季節の区間を正しく求める', () => {
    expect(dateInterval(day(2024, 4, 12))).toEqual([dayNumber(2024, 4, 12), dayNumber(2024, 4, 13)])
    expect(dateInterval({ start: { p: 'month', y: 2024, m: 12 } })).toEqual([dayNumber(2024, 12, 1), dayNumber(2025, 1, 1)])
    expect(dateInterval({ start: { p: 'year', y: 2024 } })).toEqual([dayNumber(2024, 1, 1), dayNumber(2025, 1, 1)])
    expect(dateInterval({ start: { p: 'season', y: 2024, s: 'spring' } })).toEqual([dayNumber(2024, 3, 1), dayNumber(2024, 6, 1)])
    // 冬は12月〜翌2月（2025年はうるう年ではない）
    expect(dateInterval({ start: { p: 'season', y: 2024, s: 'winter' } })).toEqual([dayNumber(2024, 12, 1), dayNumber(2025, 3, 1)])
  })

  it('期間は開始の始まりから終了の終わりまで', () => {
    const fd: FuzzyDate = { start: { p: 'month', y: 2024, m: 4 }, end: { p: 'month', y: 2024, m: 6 } }
    expect(dateInterval(fd)).toEqual([dayNumber(2024, 4, 1), dayNumber(2024, 7, 1)])
    const mixed: FuzzyDate = { start: { p: 'season', y: 2023, s: 'autumn' }, end: { p: 'day', y: 2024, m: 3, d: 15 } }
    expect(dateInterval(mixed)).toEqual([dayNumber(2023, 9, 1), dayNumber(2024, 3, 16)])
  })

  it('「頃」は並び替えで動かせる範囲だけを広げる', () => {
    const fd: FuzzyDate = { start: { p: 'month', y: 2024, m: 4, approx: true } }
    const [lo, hi] = dateInterval(fd)
    const [alo, ahi] = allowedInterval(fd)
    expect(alo).toBeLessThan(lo)
    expect(ahi).toBeGreaterThan(hi)
    // 既定位置は元の区間の中央のまま
    expect(autoKey(fd)).toBe((lo + hi) / 2)
  })
})

describe('自動配置', () => {
  it('月は月の中央、年は年の中央、季節は季節の中央、期間は期間の中央', () => {
    expect(autoKey({ start: { p: 'month', y: 2024, m: 4 } })).toBe(dayNumber(2024, 4, 16))
    expect(fromDayNumber(autoKey({ start: { p: 'year', y: 2024 } })).m).toBe(7)
    expect(fromDayNumber(autoKey({ start: { p: 'season', y: 2024, s: 'spring' } })).m).toBe(4)
    const range: FuzzyDate = { start: { p: 'month', y: 2024, m: 4 }, end: { p: 'month', y: 2024, m: 6 } }
    expect(fromDayNumber(autoKey(range)).m).toBe(5)
  })

  it('不明な日付を1日や1月で埋めない（月指定は月初ではなく中央）', () => {
    const k = autoKey({ start: { p: 'month', y: 2024, m: 4 } })
    expect(k).not.toBe(dayNumber(2024, 4, 1))
  })

  it('単独の冬は年の境目の帯に置く', () => {
    const k = autoKey({ start: { p: 'season', y: 2024, s: 'winter' } })
    expect(k).toBe(bandKey(2024))
    expect(bandYearOfKey(k)).toBe(2024)
    // 12月31日の記録より後、翌年1月1日の記録より前
    expect(k).toBeGreaterThan(dayNumber(2024, 12, 31) + 0.5)
    expect(k).toBeLessThan(dayNumber(2025, 1, 1))
    expect(yearOfKey(k)).toBe(2024)
  })

  it('冬が期間の端点のときは帯ではなく中央', () => {
    const fd: FuzzyDate = { start: { p: 'season', y: 2023, s: 'winter' }, end: { p: 'season', y: 2024, s: 'spring' } }
    expect(bandYearOfKey(autoKey(fd))).toBeNull()
  })
})

describe('検証', () => {
  it('存在しない日付・逆転した期間を拒否する', () => {
    expect(validateFuzzyDate(day(2023, 2, 29))).not.toBeNull()
    expect(validateFuzzyDate(day(2024, 2, 29))).toBeNull()
    expect(
      validateFuzzyDate({ start: { p: 'month', y: 2024, m: 6 }, end: { p: 'month', y: 2024, m: 4 } }),
    ).not.toBeNull()
    expect(validateFuzzyDate({ start: { p: 'year', y: 2024 }, end: { p: 'year', y: 2024 } })).not.toBeNull()
  })
})

describe('表示', () => {
  it('精度に応じた日本語表記', () => {
    expect(formatFuzzyDate(day(2024, 4, 12))).toBe('2024年4月12日')
    expect(formatFuzzyDate({ start: { p: 'month', y: 2024, m: 4 } })).toBe('2024年4月')
    expect(formatFuzzyDate({ start: { p: 'year', y: 2024, approx: true } })).toBe('2024年頃')
    expect(formatFuzzyDate({ start: { p: 'season', y: 2024, s: 'spring' } })).toBe('2024年 春')
    expect(formatFuzzyDate({ start: { p: 'season', y: 2024, s: 'winter' } })).toBe('2024〜25年 冬')
    expect(formatFuzzyDate({ start: { p: 'month', y: 2024, m: 4 }, end: { p: 'month', y: 2024, m: 6 } })).toBe(
      '2024年4月〜6月',
    )
    expect(
      formatFuzzyDate({ start: { p: 'day', y: 2024, m: 4, d: 10 }, end: { p: 'day', y: 2024, m: 4, d: 25 } }),
    ).toBe('2024年4月10日〜25日')
    expect(
      formatFuzzyDate({
        start: { p: 'season', y: 2023, s: 'autumn', approx: true },
        end: { p: 'season', y: 2024, s: 'spring', approx: true },
      }),
    ).toBe('2023年 秋頃〜2024年 春頃')
  })

  it('年見出しの中では年を省略する', () => {
    expect(formatFuzzyDate(day(2024, 4, 12), 2024)).toBe('4月12日')
    expect(formatFuzzyDate(day(2024, 4, 12), 2023)).toBe('2024年4月12日')
  })
})

describe('絞り込み用', () => {
  it('季節は区間が半年以内のときだけ判定する', () => {
    expect(seasonsOfInterval(dateInterval({ start: { p: 'month', y: 2024, m: 4 }, end: { p: 'month', y: 2024, m: 6 } }))).toEqual([
      'spring',
      'summer',
    ])
    expect(seasonsOfInterval(dateInterval({ start: { p: 'year', y: 2024 } }))).toEqual([])
    expect(seasonsOfInterval(dateInterval(day(2024, 1, 5)))).toEqual(['winter'])
  })

  it('区間が触れる年', () => {
    expect(yearsOfInterval(dateInterval({ start: { p: 'season', y: 2024, s: 'winter' } }))).toEqual([2024, 2025])
  })
})
