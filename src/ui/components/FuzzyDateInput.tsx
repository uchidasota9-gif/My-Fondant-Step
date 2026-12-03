/**
 * 曖昧な日付の入力。精度（日付・年月・季節・年）を選び、必要なら期間と「頃」を指定する。
 * 細かい精度に切り替えたとき、不明な月・日は未選択のままにして勝手に補わない。
 */
import { useId } from 'react'
import {
  autoKey,
  type DatePoint,
  daysInMonth,
  formatFuzzyDate,
  formatKey,
  type FuzzyDate,
  isSingleWinter,
  type Precision,
  SEASON_LABEL,
  type Season,
  SEASONS,
  seasonOfMonth,
  seasonYearOfMonth,
  todayPoint,
  validateFuzzyDate,
} from '../../domain/fuzzyDate'
import f from '../styles/forms.module.css'
import s from './FuzzyDateInput.module.css'

const PRECISIONS: { id: Precision; label: string }[] = [
  { id: 'day', label: '日付' },
  { id: 'month', label: '年月' },
  { id: 'season', label: '季節' },
  { id: 'year', label: '年' },
]

const thisYear = todayPoint().y
const YEARS = Array.from({ length: thisYear + 2 - 1900 }, (_, i) => thisYear + 1 - i)

/** 精度を切り替えたときに、分かっている情報だけを引き継ぐ */
export function convertPoint(p: DatePoint, to: Precision): DatePoint {
  const approx = p.approx ? { approx: true } : {}
  const month = p.p === 'day' || p.p === 'month' ? p.m : 0
  switch (to) {
    case 'day':
      return { p: 'day', y: p.y, m: month, d: p.p === 'day' ? p.d : 0, ...approx }
    case 'month':
      return { p: 'month', y: p.y, m: month, ...approx }
    case 'season':
      if (p.p === 'season') return { ...p }
      if (month) return { p: 'season', y: seasonYearOfMonth(p.y, month), s: seasonOfMonth(month), ...approx }
      return { p: 'season', y: p.y, s: '' as Season, ...approx }
    case 'year':
      return { p: 'year', y: p.y, ...approx }
  }
}

function PointInput({
  point,
  onChange,
  idPrefix,
  label,
}: {
  point: DatePoint
  onChange: (p: DatePoint) => void
  idPrefix: string
  label: string
}) {
  const winter = point.p === 'season' && point.s === 'winter'
  return (
    <div className={s.point}>
      <div className={f.segmented} role="group" aria-label={`${label}の精度`}>
        {PRECISIONS.map((x) => (
          <button
            key={x.id}
            type="button"
            aria-pressed={point.p === x.id}
            onClick={() => point.p !== x.id && onChange(convertPoint(point, x.id))}
          >
            {x.label}
          </button>
        ))}
      </div>

      <div className={s.selects}>
        <label className={s.selectBox}>
          <span className="visually-hidden">{label}の年</span>
          <select
            id={`${idPrefix}-y`}
            className={f.select}
            value={point.y}
            onChange={(e) => onChange({ ...point, y: Number(e.target.value) } as DatePoint)}
          >
            {YEARS.map((y) => (
              <option key={y} value={y}>
                {winter ? `${y}〜${String((y + 1) % 100).padStart(2, '0')}年` : `${y}年`}
              </option>
            ))}
          </select>
        </label>

        {(point.p === 'month' || point.p === 'day') && (
          <label className={s.selectBox}>
            <span className="visually-hidden">{label}の月</span>
            <select
              className={f.select}
              value={point.m}
              onChange={(e) => {
                const m = Number(e.target.value)
                if (point.p === 'day') {
                  const d = point.d && m && point.d > daysInMonth(point.y, m) ? 0 : point.d
                  onChange({ ...point, m, d })
                } else onChange({ ...point, m })
              }}
            >
              <option value={0}>月</option>
              {Array.from({ length: 12 }, (_, i) => (
                <option key={i + 1} value={i + 1}>
                  {i + 1}月
                </option>
              ))}
            </select>
          </label>
        )}

        {point.p === 'day' && (
          <label className={s.selectBox}>
            <span className="visually-hidden">{label}の日</span>
            <select
              className={f.select}
              value={point.d}
              onChange={(e) => onChange({ ...point, d: Number(e.target.value) })}
            >
              <option value={0}>日</option>
              {Array.from({ length: point.m ? daysInMonth(point.y, point.m) : 31 }, (_, i) => (
                <option key={i + 1} value={i + 1}>
                  {i + 1}日
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {point.p === 'season' && (
        <div className={f.segmented} role="group" aria-label={`${label}の季節`}>
          {SEASONS.map((x) => (
            <button key={x} type="button" aria-pressed={point.s === x} onClick={() => onChange({ ...point, s: x })}>
              {SEASON_LABEL[x]}
            </button>
          ))}
        </div>
      )}

      <label className={f.check}>
        <input
          type="checkbox"
          checked={Boolean(point.approx)}
          onChange={(e) => onChange({ ...point, approx: e.target.checked || undefined } as DatePoint)}
        />
        頃（はっきりしない）
      </label>
    </div>
  )
}

/** 新しく入力するときの日付（年月。必要なら日付・季節・年・期間に切り替えられる） */
export function defaultDate(): FuzzyDate {
  const t = todayPoint()
  return { start: { p: 'month', y: t.y, m: t.m } }
}

export function FuzzyDateInput({
  value,
  onChange,
  allowRange = true,
  showPlacement = true,
  label = '日付',
}: {
  value: FuzzyDate
  onChange: (v: FuzzyDate) => void
  allowRange?: boolean
  showPlacement?: boolean
  label?: string
}) {
  const id = useId()
  const error = validateFuzzyDate(value)
  const isRange = Boolean(value.end)
  return (
    <div className={s.wrap}>
      <PointInput
        idPrefix={`${id}-start`}
        label={isRange ? '開始' : label}
        point={value.start}
        onChange={(start) => onChange({ ...value, start })}
      />
      {allowRange && (
        <label className={f.check}>
          <input
            type="checkbox"
            checked={isRange}
            onChange={(e) =>
              onChange(
                e.target.checked
                  ? { start: value.start, end: { ...value.start, approx: undefined } as DatePoint }
                  : { start: value.start },
              )
            }
          />
          期間にする（〜まで）
        </label>
      )}
      {value.end && (
        <div className={s.end}>
          <span className={s.endLabel}>終了</span>
          <PointInput
            idPrefix={`${id}-end`}
            label="終了"
            point={value.end}
            onChange={(end) => onChange({ ...value, end })}
          />
        </div>
      )}
      <p className={error ? f.error : s.preview} aria-live="polite">
        {error ?? (
          <>
            {formatFuzzyDate(value)}
            {showPlacement && (
              <span className={s.placement}>
                {isSingleWinter(value)
                  ? `タイムラインでは${value.start.y}年と${value.start.y + 1}年の境目（冬の帯）に表示します`
                  : `タイムラインでは${formatKey(autoKey(value))}ごろの位置に表示します`}
              </span>
            )}
          </>
        )}
      </p>
    </div>
  )
}
