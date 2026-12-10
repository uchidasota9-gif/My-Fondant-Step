/** 全文検索と絞り込み（条件は URL に保持する） */
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { SEASON_LABEL, SEASONS, todayPoint } from '../../domain/fuzzyDate'
import {
  activeFilterCount,
  buildSearchIndex,
  EMPTY_FILTERS,
  filterOptions,
  filtersToParams,
  paramsToFilters,
  search,
  type SearchFilters,
  type YearMonth,
} from '../../domain/search'
import { Artwork } from '../components/Media'
import { MemoryListItem } from '../components/MemoryListItem'
import { useListParams } from '../layout/splitView'
import { useArchive } from '../state/archive'
import f from '../styles/forms.module.css'
import s from './SearchPage.module.css'

function toggle<T>(list: T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v]
}

function SelectAdd({ label, options, selected, onAdd }: { label: string; options: { value: string; label: string }[]; selected: string[]; onAdd: (v: string) => void }) {
  const rest = options.filter((o) => !selected.includes(o.value))
  if (!rest.length) return null
  return (
    <select className={f.select} aria-label={`${label}を追加`} value="" onChange={(e) => e.target.value && onAdd(e.target.value)}>
      <option value="">{label}を選ぶ</option>
      {rest.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  )
}

function YearMonthInput({ value, onChange, label, years }: { value: YearMonth | null; onChange: (v: YearMonth | null) => void; label: string; years: number[] }) {
  return (
    <div className={f.row}>
      <select
        className={f.select}
        aria-label={`${label}の年`}
        value={value?.y ?? ''}
        onChange={(e) => onChange(e.target.value ? { y: Number(e.target.value), m: value?.m ?? (label === 'から' ? 1 : 12) } : null)}
      >
        <option value="">{label === 'から' ? '指定なし' : '指定なし'}</option>
        {years.map((y) => (
          <option key={y} value={y}>
            {y}年
          </option>
        ))}
      </select>
      <select className={f.select} aria-label={`${label}の月`} value={value?.m ?? ''} disabled={!value} onChange={(e) => value && onChange({ ...value, m: Number(e.target.value) })}>
        {Array.from({ length: 12 }, (_, i) => (
          <option key={i + 1} value={i + 1}>
            {i + 1}月
          </option>
        ))}
      </select>
      <span className={s.rangeLabel}>{label}</span>
    </div>
  )
}

export function SearchPage() {
  const archive = useArchive()
  // PC の画面では、検索結果の詳細を右側に開いたまま検索し直せる
  const [params, setParams] = useListParams()
  const { query, filters } = paramsToFilters(params)
  const [text, setText] = useState(query)
  const [open, setOpen] = useState(activeFilterCount(filters) > 0)
  const index = useMemo(() => (archive ? buildSearchIndex(archive.snapshot) : null), [archive])
  const options = useMemo(() => (archive ? filterOptions(archive.snapshot) : null), [archive])
  if (!archive || !index || !options) return <p className={s.loading}>読み込んでいます…</p>

  const apply = (q: string, f2: SearchFilters) => setParams(filtersToParams(q, f2), { replace: true })
  const setFilters = (patch: Partial<SearchFilters>) => apply(query, { ...filters, ...patch })
  const active = activeFilterCount(filters)
  const hasQuery = query.trim().length > 0
  const result = hasQuery || active ? search(archive.snapshot, index, archive.layout.order, query, filters) : null
  const rangeYears = (() => {
    const ys = options.years
    if (!ys.length) return [todayPoint().y]
    const out: number[] = []
    for (let y = ys[ys.length - 1]; y >= ys[0]; y--) out.push(y)
    return out
  })()

  return (
    <div className={s.page}>
      <form
        className={s.searchRow}
        onSubmit={(e) => {
          e.preventDefault()
          apply(text, filters)
        }}
      >
        <input
          className={f.input}
          type="search"
          enterKeyHint="search"
          placeholder="曲名・アーティスト・思い出・場所・グループなど"
          aria-label="検索語"
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            apply(e.target.value, filters)
          }}
        />
        <button type="button" className={`${f.button} ${f.small}`} aria-expanded={open} onClick={() => setOpen(!open)} style={{ flex: 'none' }}>
          絞り込み{active > 0 && <span className={s.badge}>{active}</span>}
        </button>
      </form>

      {open && (
        <div className={s.filters}>
          {options.years.length > 0 && (
            <div className={s.group}>
              <span className={s.groupLabel}>年</span>
              <div className={f.chips}>
                {options.years.map((y) => (
                  <button key={y} type="button" className={f.chip} aria-pressed={filters.years.includes(y)} onClick={() => setFilters({ years: toggle(filters.years, y) })}>
                    {y}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className={s.group}>
            <span className={s.groupLabel}>期間</span>
            <YearMonthInput label="から" value={filters.rangeFrom} onChange={(rangeFrom) => setFilters({ rangeFrom })} years={rangeYears} />
            <YearMonthInput label="まで" value={filters.rangeTo} onChange={(rangeTo) => setFilters({ rangeTo })} years={rangeYears} />
          </div>
          <div className={s.group}>
            <span className={s.groupLabel}>季節</span>
            <div className={f.chips}>
              {SEASONS.map((x) => (
                <button key={x} type="button" className={f.chip} aria-pressed={filters.seasons.includes(x)} onClick={() => setFilters({ seasons: toggle(filters.seasons, x) })}>
                  {SEASON_LABEL[x]}
                </button>
              ))}
            </div>
            <span className={f.hint}>「2020年」のように年だけの記録は季節が分からないため対象外です。</span>
          </div>
          {archive.snapshot.music.length > 0 && (
            <div className={s.group}>
              <span className={s.groupLabel}>曲</span>
              <SelectedChips values={filters.musicIds} label={(v) => archive.musicById.get(v)?.title ?? v} onRemove={(v) => setFilters({ musicIds: filters.musicIds.filter((x) => x !== v) })} />
              <SelectAdd
                label="曲"
                options={archive.snapshot.music.map((m) => ({ value: m.id, label: `${m.title}（${m.artist || 'アーティスト不明'}）` }))}
                selected={filters.musicIds}
                onAdd={(v) => setFilters({ musicIds: [...filters.musicIds, v] })}
              />
            </div>
          )}
          {options.artists.length > 0 && (
            <div className={s.group}>
              <span className={s.groupLabel}>アーティスト</span>
              <SelectedChips values={filters.artists} label={(v) => v} onRemove={(v) => setFilters({ artists: filters.artists.filter((x) => x !== v) })} />
              <SelectAdd label="アーティスト" options={options.artists.map((a) => ({ value: a, label: a }))} selected={filters.artists} onAdd={(v) => setFilters({ artists: [...filters.artists, v] })} />
            </div>
          )}
          {archive.snapshot.groups.length > 0 && (
            <div className={s.group}>
              <span className={s.groupLabel}>期間グループ</span>
              <div className={f.chips}>
                {archive.snapshot.groups.map((g) => (
                  <button key={g.id} type="button" className={f.chip} aria-pressed={filters.groupIds.includes(g.id)} onClick={() => setFilters({ groupIds: toggle(filters.groupIds, g.id) })}>
                    {g.name}
                  </button>
                ))}
              </div>
            </div>
          )}
          {options.places.length > 0 && (
            <div className={s.group}>
              <span className={s.groupLabel}>場所</span>
              <SelectedChips values={filters.places} label={(v) => v} onRemove={(v) => setFilters({ places: filters.places.filter((x) => x !== v) })} />
              <SelectAdd label="場所" options={options.places.map((p) => ({ value: p, label: p }))} selected={filters.places} onAdd={(v) => setFilters({ places: [...filters.places, v] })} />
            </div>
          )}
          {options.affiliations.length > 0 && (
            <div className={s.group}>
              <span className={s.groupLabel}>所属</span>
              <div className={f.chips}>
                {options.affiliations.map((a) => (
                  <button key={a} type="button" className={f.chip} aria-pressed={filters.affiliations.includes(a)} onClick={() => setFilters({ affiliations: toggle(filters.affiliations, a) })}>
                    {a}
                  </button>
                ))}
              </div>
            </div>
          )}
          {options.grades.length > 0 && (
            <div className={s.group}>
              <span className={s.groupLabel}>学年</span>
              <div className={f.chips}>
                {options.grades.map((g) => (
                  <button key={g.key} type="button" className={f.chip} aria-pressed={filters.grades.includes(g.key)} onClick={() => setFilters({ grades: toggle(filters.grades, g.key) })}>
                    {g.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {active > 0 && (
            <button type="button" className={`${f.ghost} ${f.small}`} onClick={() => apply(query, EMPTY_FILTERS)}>
              条件をすべて外す
            </button>
          )}
        </div>
      )}

      {!result ? (
        <p className={s.hint}>言葉を入力するか、絞り込みの条件を選んでください。複数の言葉はスペースで区切ると、すべてを含む記録を探します。</p>
      ) : (
        <>
          <h2 className={s.resultTitle}>思い出 {result.memoryIds.length}件</h2>
          {result.memoryIds.length === 0 ? (
            <p className={s.hint}>該当する思い出はありません。</p>
          ) : (
            <ul className={s.results}>
              {result.memoryIds.map((id) => (
                <MemoryListItem key={id} memory={archive.memoryById.get(id)!} />
              ))}
            </ul>
          )}
          {result.musicIds.length > 0 && (
            <>
              <h2 className={s.resultTitle}>曲 {result.musicIds.length}件</h2>
              <ul className={s.results}>
                {result.musicIds.map((mid) => {
                  const m = archive.musicById.get(mid)!
                  return (
                    <li key={mid} className={s.simpleRow}>
                      <Link to={`/songs/${mid}`}>
                        <Artwork music={m} size={36} />
                        <span>
                          {m.title}
                          <span className={s.sub}>{m.artist}</span>
                        </span>
                      </Link>
                    </li>
                  )
                })}
              </ul>
            </>
          )}
          {result.groupIds.length > 0 && (
            <>
              <h2 className={s.resultTitle}>期間グループ {result.groupIds.length}件</h2>
              <ul className={s.results}>
                {result.groupIds.map((gid) => (
                  <li key={gid} className={s.simpleRow}>
                    <Link to={`/groups/${gid}`}>
                      <span>{archive.groupById.get(gid)?.name}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  )
}

function SelectedChips({ values, label, onRemove }: { values: string[]; label: (v: string) => string; onRemove: (v: string) => void }) {
  if (!values.length) return null
  return (
    <div className={f.chips} style={{ marginBottom: 6 }}>
      {values.map((v) => (
        <button key={v} type="button" className={f.chip} aria-pressed onClick={() => onRemove(v)} aria-label={`${label(v)}を外す`}>
          {label(v)} ×
        </button>
      ))}
    </div>
  )
}


