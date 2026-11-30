/**
 * 曲を選ぶシート（Instagram の音楽追加に近い操作）。
 * - 検索：iTunes で曲名・アーティスト名から探す（失敗しても手入力に切り替えられる）
 * - 登録済み：一度登録した曲を別の思い出にも使う
 * - 手入力：曲名・アーティスト名などを直接入力する
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { db } from '../../db/db'
import { addMusicFromSearch, saveMusic } from '../../db/repo'
import { normalizeText } from '../../domain/search'
import { candidateToMusicInput, itunesProvider, type SongCandidate, SongSearchError } from '../../services/songSearch'
import f from '../styles/forms.module.css'
import { useArchive } from '../state/archive'
import { useFeedback } from './Feedback'
import { Artwork } from './Media'
import { Sheet } from './Sheet'
import s from './SongPicker.module.css'

type Tab = 'search' | 'library' | 'manual'

export function SongPicker({
  open,
  onClose,
  onPick,
  excludeIds = [],
  title = '曲を追加',
}: {
  open: boolean
  onClose: () => void
  onPick: (musicId: string) => void
  excludeIds?: string[]
  title?: string
}) {
  const archive = useArchive()
  const [tab, setTab] = useState<Tab>('search')
  return (
    <Sheet open={open} onClose={onClose} title={title} tall>
      <div className={f.segmented} role="tablist" style={{ marginBottom: 14 }}>
        {(
          [
            ['search', '検索'],
            ['library', `登録済み（${archive?.snapshot.music.length ?? 0}）`],
            ['manual', '手入力'],
          ] as const
        ).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-pressed={tab === id} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'search' && <SearchTab onPick={onPick} onManual={() => setTab('manual')} />}
      {tab === 'library' && <LibraryTab onPick={onPick} excludeIds={excludeIds} />}
      {tab === 'manual' && <ManualTab onPick={onPick} />}
    </Sheet>
  )
}

function SearchTab({ onPick, onManual }: { onPick: (id: string) => void; onManual: () => void }) {
  const archive = useArchive()
  const { toast } = useFeedback()
  const [term, setTerm] = useState('')
  const [results, setResults] = useState<SongCandidate[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState<number | null>(null)
  const controller = useRef<AbortController | null>(null)
  const registered = useMemo(
    () => new Map((archive?.snapshot.music ?? []).filter((m) => m.itunesTrackId !== null).map((m) => [m.itunesTrackId!, m.id])),
    [archive],
  )

  const run = async (q: string) => {
    controller.current?.abort()
    if (q.trim().length < 1) return
    const c = new AbortController()
    controller.current = c
    setLoading(true)
    setError(null)
    try {
      const r = await itunesProvider.search(q, c.signal)
      if (!c.signal.aborted) setResults(r)
    } catch (e) {
      if ((e as Error).name === 'AbortError') return
      setError(e instanceof SongSearchError ? e.message : '曲検索に失敗しました。手入力でも登録できます')
      setResults(null)
    } finally {
      if (controller.current === c) setLoading(false)
    }
  }

  // 入力が止まってから検索する（API の回数制限に配慮）
  useEffect(() => {
    const q = term.trim()
    if (q.length < 2) return
    const timer = window.setTimeout(() => run(q), 800)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term])

  useEffect(() => () => controller.current?.abort(), [])

  const pick = async (c: SongCandidate) => {
    setSaving(c.trackId)
    try {
      const { id } = await addMusicFromSearch(db, candidateToMusicInput(c))
      onPick(id)
    } catch (e) {
      toast({ message: `曲を登録できませんでした：${(e as Error).message}`, tone: 'error' })
    } finally {
      setSaving(null)
    }
  }

  return (
    <div>
      <form
        className={f.row}
        onSubmit={(e) => {
          e.preventDefault()
          run(term)
        }}
      >
        <input
          className={f.input}
          type="search"
          inputMode="search"
          enterKeyHint="search"
          placeholder="曲名・アーティスト名"
          aria-label="曲名・アーティスト名で検索"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          autoFocus
        />
        <button type="submit" className={`${f.button} ${f.small}`} style={{ flex: 'none' }} disabled={!term.trim()}>
          検索
        </button>
      </form>

      {loading && <p className={s.status}>検索しています…</p>}
      {error && (
        <div className={s.error}>
          <p>{error}</p>
          <button type="button" className={`${f.button} ${f.small}`} onClick={onManual}>
            手入力で登録する
          </button>
        </div>
      )}
      {results && !loading && results.length === 0 && (
        <div className={s.status}>
          <p>見つかりませんでした。別の言葉で探すか、手入力で登録できます。</p>
          <button type="button" className={`${f.button} ${f.small}`} onClick={onManual} style={{ marginTop: 8 }}>
            手入力で登録する
          </button>
        </div>
      )}
      {results && results.length > 0 && (
        <ul className={s.list}>
          {results.map((c) => (
            <li key={c.trackId}>
              <button type="button" className={s.result} onClick={() => pick(c)} disabled={saving !== null}>
                <Artwork music={{ ...candidateToMusicInput(c), id: '', createdAt: '', updatedAt: '' }} size={44} />
                <span className={s.text}>
                  <span className={s.title}>{c.title}</span>
                  <span className={s.meta}>
                    {c.artist}
                    {c.album && <span className={s.album}>{c.album}</span>}
                  </span>
                </span>
                <span className={s.badge}>{saving === c.trackId ? '追加中' : registered.has(c.trackId) ? '登録済み' : ''}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className={s.credit}>
        検索には Apple の iTunes Search API を使います。検索語は Apple に送信されます。ジャケット画像は表示のみで、端末には保存しません。
      </p>
    </div>
  )
}

function LibraryTab({ onPick, excludeIds }: { onPick: (id: string) => void; excludeIds: string[] }) {
  const archive = useArchive()
  const [q, setQ] = useState('')
  if (!archive) return null
  const tokens = normalizeText(q).split(' ').filter(Boolean)
  const list = [...archive.snapshot.music]
    .filter((m) => tokens.every((t) => normalizeText(`${m.title} ${m.artist} ${m.album}`).includes(t)))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
  return (
    <div>
      <input
        className={f.input}
        type="search"
        placeholder="登録済みの曲を絞り込む"
        aria-label="登録済みの曲を絞り込む"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {list.length === 0 ? (
        <p className={s.status}>まだ登録された曲はありません。検索か手入力で追加できます。</p>
      ) : (
        <ul className={s.list}>
          {list.map((m) => {
            const used = archive.linksByMusic.get(m.id)?.length ?? 0
            const excluded = excludeIds.includes(m.id)
            return (
              <li key={m.id}>
                <button type="button" className={s.result} onClick={() => onPick(m.id)} disabled={excluded}>
                  <Artwork music={m} size={44} />
                  <span className={s.text}>
                    <span className={s.title}>{m.title}</span>
                    <span className={s.meta}>{m.artist || 'アーティスト不明'}</span>
                  </span>
                  <span className={s.badge}>{excluded ? '追加済み' : used ? `思い出 ${used}` : ''}</span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function ManualTab({ onPick }: { onPick: (id: string) => void }) {
  const archive = useArchive()
  const { confirm, toast } = useFeedback()
  const [title, setTitle] = useState('')
  const [artist, setArtist] = useState('')
  const [album, setAlbum] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    if (!title.trim() || !archive) return
    const sig = `${normalizeText(title)}|${normalizeText(artist)}`
    const twin = archive.snapshot.music.find((m) => `${normalizeText(m.title)}|${normalizeText(m.artist)}` === sig)
    if (twin) {
      const useExisting = await confirm({
        title: '同じ曲が登録されています',
        message: `「${twin.title}」（${twin.artist || 'アーティスト不明'}）がすでにあります。登録済みの曲を使いますか？`,
        confirmLabel: '登録済みの曲を使う',
        cancelLabel: '新しく登録する',
      })
      if (useExisting) return onPick(twin.id)
    }
    setBusy(true)
    try {
      const id = await saveMusic(db, {
        title,
        artist,
        album,
        source: 'manual',
        itunesTrackId: null,
        artworkUrl: null,
        trackViewUrl: null,
        releaseDate: null,
      })
      onPick(id)
    } catch (e) {
      toast({ message: `登録できませんでした：${(e as Error).message}`, tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <label className={f.field}>
        <span className={f.label}>
          曲名 <span className={f.required}>必須</span>
        </span>
        <input className={f.input} value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
      </label>
      <label className={f.field}>
        <span className={f.label}>アーティスト</span>
        <input className={f.input} value={artist} onChange={(e) => setArtist(e.target.value)} />
      </label>
      <label className={f.field}>
        <span className={f.label}>アルバム</span>
        <input className={f.input} value={album} onChange={(e) => setAlbum(e.target.value)} />
      </label>
      <p className={f.hint} style={{ marginBottom: 16 }}>
        ジャケット画像は、登録後に曲のページで自分の写真を設定できます。
      </p>
      <button type="submit" className={f.primary} disabled={!title.trim() || busy} style={{ width: '100%' }}>
        この曲を登録して追加
      </button>
    </form>
  )
}
