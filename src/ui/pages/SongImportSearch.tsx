/**
 * まとめて登録で、1曲を自分で検索し直すシート。
 * 検索語（初めは読み込んだ曲名とアーティスト名）で iTunes を検索し、結果から選ぶ。
 * 検索しても見つからなかったとき（または検索できなかったとき）だけ、
 * 曲名・アーティスト名を自分で直して「ジャケットなしで登録」を選べるようにする。
 */
import { useEffect, useRef, useState } from 'react'
import type { ImportEntry } from '../../domain/songImport'
import { candidateToMusicInput, itunesProvider, type SongCandidate, SongSearchError } from '../../services/songSearch'
import { Artwork } from '../components/Media'
import { Sheet } from '../components/Sheet'
import p from '../components/SongPicker.module.css'
import f from '../styles/forms.module.css'
import s from './SongImportPage.module.css'

export type SearchResolution = { kind: 'pick'; candidate: SongCandidate } | { kind: 'manual'; title: string; artist: string }

export function SongImportSearch({
  entry,
  registeredTracks,
  onResolve,
  onClose,
}: {
  entry: ImportEntry
  /** アプリに登録済みの iTunes の曲（結果に「登録済み」と出す） */
  registeredTracks: ReadonlySet<number>
  onResolve: (resolution: SearchResolution) => void
  onClose: () => void
}) {
  const [term, setTerm] = useState(`${entry.title} ${entry.artist}`.trim())
  const [results, setResults] = useState<SongCandidate[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [title, setTitle] = useState(entry.title)
  const [artist, setArtist] = useState(entry.artist)
  const controller = useRef<AbortController | null>(null)

  const run = async (q: string) => {
    if (!q.trim()) return
    controller.current?.abort()
    const c = new AbortController()
    controller.current = c
    setLoading(true)
    setError(null)
    setResults(null)
    try {
      const r = await itunesProvider.search(q.trim(), c.signal)
      if (!c.signal.aborted) setResults(r)
    } catch (e) {
      if ((e as Error).name === 'AbortError') return
      setError(e instanceof SongSearchError ? e.message : `検索できませんでした：${(e as Error).message}`)
    } finally {
      if (controller.current === c) setLoading(false)
    }
  }

  // 開いたら、読み込んだ曲名とアーティスト名でまず検索する
  useEffect(() => {
    void run(term)
    return () => controller.current?.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 自分で検索しても見つからなかった（または検索できなかった）ときだけ、ジャケットなしでの登録を出す
  const notFound = !loading && ((results !== null && results.length === 0) || error !== null)

  return (
    <Sheet open onClose={onClose} title="曲を検索" tall>
      <p className={s.searchFrom}>
        読み込んだ曲：{entry.title}
        {entry.artist && `／${entry.artist}`}
      </p>
      <form
        className={f.row}
        onSubmit={(e) => {
          e.preventDefault()
          void run(term)
        }}
      >
        <input
          className={f.input}
          type="search"
          inputMode="search"
          enterKeyHint="search"
          aria-label="曲名・アーティスト名で検索"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
        />
        <button type="submit" className={`${f.button} ${f.small}`} style={{ flex: 'none' }} disabled={!term.trim() || loading}>
          検索
        </button>
      </form>
      <p className={f.hint}>曲名だけ・アーティスト名だけ・英語やローマ字の表記などに変えて検索できます。</p>

      {loading && <p className={p.status}>検索しています…</p>}
      {results && results.length > 0 && (
        <ul className={p.list} aria-label="検索結果">
          {results.map((c) => (
            <li key={c.trackId}>
              <button type="button" className={p.result} onClick={() => onResolve({ kind: 'pick', candidate: c })}>
                <Artwork music={{ ...candidateToMusicInput(c), id: '', createdAt: '', updatedAt: '' }} size={44} />
                <span className={p.text}>
                  <span className={p.title}>{c.title}</span>
                  <span className={p.meta}>
                    {c.artist}
                    {c.album && <span className={p.album}>{c.album}</span>}
                  </span>
                </span>
                <span className={p.badge}>{registeredTracks.has(c.trackId) ? '登録済み' : ''}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {notFound && (
        <div className={s.fallback}>
          <p className={error ? s.fallbackError : undefined}>
            {error
              ? `${error}　時間をおいて検索し直すか、ジャケットなしで登録できます。`
              : '見つかりませんでした。別の言葉で検索し直すか、ジャケットなしで登録できます。'}
          </p>
          <label className={f.field}>
            <span className={f.label}>曲名</span>
            <input className={f.input} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className={f.field}>
            <span className={f.label}>アーティスト</span>
            <input className={f.input} value={artist} maxLength={200} onChange={(e) => setArtist(e.target.value)} />
          </label>
          <button
            type="button"
            className={f.button}
            disabled={!title.trim()}
            onClick={() => onResolve({ kind: 'manual', title: title.trim(), artist: artist.trim() })}
          >
            この名前で登録する（ジャケットなし）
          </button>
        </div>
      )}
    </Sheet>
  )
}
