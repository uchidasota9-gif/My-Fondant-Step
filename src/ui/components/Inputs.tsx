/** 学年の選択・所属などの複数入力 */
import { useId, useState } from 'react'
import { GRADE_STAGES, type Grade, type GradeStage, stageInfo } from '../../domain/grade'
import f from '../styles/forms.module.css'

export function GradePicker({ value, onChange }: { value: Grade | null; onChange: (g: Grade | null) => void }) {
  const info = value ? stageInfo(value.stage) : null
  return (
    <div className={f.row}>
      <select
        className={f.select}
        aria-label="学年の区分"
        value={value?.stage ?? ''}
        onChange={(e) => {
          const stage = e.target.value as GradeStage | ''
          if (!stage) return onChange(null)
          const next = stageInfo(stage)
          onChange({ stage, year: next.maxYear ? Math.min(value?.year ?? 1, next.maxYear) : null, label: value?.label ?? '' })
        }}
      >
        <option value="">選ばない</option>
        {GRADE_STAGES.map((g) => (
          <option key={g.id} value={g.id}>
            {g.label}
          </option>
        ))}
      </select>
      {value && info && info.maxYear > 0 && (
        <select
          className={f.select}
          aria-label="学年"
          value={value.year ?? ''}
          onChange={(e) => onChange({ ...value, year: e.target.value ? Number(e.target.value) : null })}
        >
          <option value="">{info.unit === '年目' ? '何年目' : '何年生'}</option>
          {Array.from({ length: info.maxYear }, (_, i) => (
            <option key={i + 1} value={i + 1}>
              {i + 1}
              {info.unit}
            </option>
          ))}
        </select>
      )}
      {value?.stage === 'other' && (
        <input
          className={f.input}
          aria-label="学年・立場（自由入力）"
          placeholder="例：留学中"
          value={value.label}
          onChange={(e) => onChange({ ...value, label: e.target.value })}
        />
      )}
    </div>
  )
}

/** 複数の値（所属など）を入力する。既存の値を候補として出す。 */
export function TagInput({
  values,
  onChange,
  suggestions,
  placeholder,
  label,
}: {
  values: string[]
  onChange: (v: string[]) => void
  suggestions: string[]
  placeholder?: string
  label: string
}) {
  const [text, setText] = useState('')
  const listId = useId()
  const add = (raw: string) => {
    const v = raw.trim()
    if (!v || values.includes(v)) return setText('')
    onChange([...values, v])
    setText('')
  }
  const rest = suggestions.filter((x) => !values.includes(x))
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      {values.length > 0 && (
        <div className={f.chips}>
          {values.map((v) => (
            <button
              key={v}
              type="button"
              className={f.chip}
              onClick={() => onChange(values.filter((x) => x !== v))}
              aria-label={`${v}を外す`}
            >
              {v}
              <span aria-hidden="true" style={{ color: 'var(--pencil)' }}>
                ×
              </span>
            </button>
          ))}
        </div>
      )}
      <div className={f.row}>
        <input
          className={f.input}
          list={listId}
          aria-label={label}
          placeholder={placeholder}
          value={text}
          enterKeyHint="done"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              add(text)
            }
          }}
          onBlur={() => text.trim() && add(text)}
        />
        <button type="button" className={`${f.button} ${f.small}`} style={{ flex: 'none' }} onClick={() => add(text)} disabled={!text.trim()}>
          追加
        </button>
      </div>
      <datalist id={listId}>
        {rest.map((x) => (
          <option key={x} value={x} />
        ))}
      </datalist>
      {rest.length > 0 && values.length === 0 && (
        <div className={f.chips}>
          {rest.slice(0, 8).map((x) => (
            <button key={x} type="button" className={f.chip} onClick={() => add(x)}>
              ＋ {x}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
