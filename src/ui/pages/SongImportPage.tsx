/**
 * 曲の一斉登録。
 * 1. YouTube のプレイリスト URL、または曲名の一覧から曲を読み込む
 * 2. 1曲ずつ iTunes で照合し、候補を確認する。見つからない曲は自分で検索し直し、
 *    それでも見つからないときだけ、曲名・アーティストを直してジャケットなしで登録できる（決めるまで登録しない）
 * 3. まとめて登録する（登録済みの曲は二重に登録せず、フォルダにだけ入れる）
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { db } from '../../db/db'
import { addMusicBulk, type FolderTarget, type MusicInput } from '../../db/repo'
import { entryKey, type ImportEntry, type LineOrder, parseSongList, parseYouTubeVideo, dedupeEntries, type MatchQuality } from '../../domain/songImport'
import { type ArtistCache, type MatchDeps, matchEntry, type MatchOutcome } from '../../services/songMatch'
import {
  candidateToMusicInput,
  itunesProvider,
  searchItunesArtists,
  searchItunesSongTitles,
  type SongCandidate,
  SongSearchError,
} from '../../services/songSearch'
import { extractPlaylistId, fetchPlaylist, YouTubeError } from '../../services/youtube'
import { useFeedback } from '../components/Feedback'
import { Artwork } from '../components/Media'
import { PageHeader } from '../components/PageHeader'
import { YouTubeKeyEditor } from '../components/YouTubeKeyEditor'
import { useArchive } from '../state/archive'
import { useSettings } from '../state/settings'
import f from '../styles/forms.module.css'
import s from './SongImportPage.module.css'
import { type SearchResolution, SongImportSearch } from './SongImportSearch'

/** chosen：自分で検索して選んだ／manual：自分で検索しても見つからず、ジャケットなしで登録すると決めた */
type Status = 'existing' | 'waiting' | 'searching' | MatchQuality | 'skipped' | 'error' | 'chosen' | 'manual'

const MATCH_DEPS: MatchDeps = {
  searchSongs: (term, signal) => itunesProvider.search(term, signal),
  searchArtists: searchItunesArtists,
  searchSongTitles: searchItunesSongTitles,
}

interface Row {
  entry: ImportEntry
  status: Status
  candidates: SongCandidate[]
  /** 選んだ候補の番号。-1 は照合しない（曲名・アーティストで登録） */
  choice: number
  /** フォルダに入れるか（新しい曲は登録もする。登録済みの曲はフォルダにだけ入れる） */
  include: boolean
  /** ジャケットなしで登録するときの曲名・アーティスト（自分で直したもの） */
  manual?: { title: string; artist: string }
  /** 照合で見つからなかった曲（自分で検索しても見つからないときだけ、曲名・アーティストで登録できる） */
  missing?: boolean
}

const STATUS_LABEL: Record<Status, string> = {
  existing: '登録済み',
  waiting: '照合待ち',
  searching: '照合中…',
  good: '照合済み',
  uncertain: '要確認',
  none: '見つからない',
  skipped: '照合しない',
  error: '照合できず',
  chosen: '検索して選択',
  manual: 'ジャケットなし',
}

/** 見つからず、まだ決めていない曲（自分で検索し直すまで、登録もフォルダへの追加もしない） */
function undecided(r: Row): boolean {
  return r.status === 'none' && r.choice < 0
}

/** 「照合しない（曲名・アーティストで登録）」を選べるか */
function nameOnlyAllowed(r: Row): boolean {
  return !r.missing || r.status === 'manual'
}

function asMusic(c: SongCandidate): MusicInput {
  return candidateToMusicInput(c)
}

/** 照合結果（または曲名・アーティスト）から、登録する内容を作る */
function toInput(r: Row): MusicInput {
  const chosen = r.choice >= 0 ? r.candidates[r.choice] : undefined
  if (chosen) return asMusic(chosen)
  return {
    title: r.manual?.title ?? r.entry.title,
    artist: r.manual?.artist ?? r.entry.artist,
    album: '',
    source: 'manual',
    itunesTrackId: null,
    artworkUrl: null,
    trackViewUrl: null,
    releaseDate: null,
  }
}

/** フォルダに入れる曲（チェックした、登録する曲と登録済みの曲。見つからず決めていない曲は除く） */
function folderMembers(rows: Row[]): Row[] {
  return rows.filter((r) => r.include && !undecided(r))
}

function pastedListName(now = new Date()) {
  return `貼り付けた一覧（${now.getMonth() + 1}月${now.getDate()}日）`
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(t)
      resolve()
    })
  })
}

export function SongImportPage() {
  const archive = useArchive()
  const settings = useSettings()
  const navigate = useNavigate()
  const { toast, confirm } = useFeedback()
  const [source, setSource] = useState<'youtube' | 'text'>('youtube')
  const [url, setUrl] = useState('')
  const [text, setText] = useState('')
  const [order, setOrder] = useState<LineOrder>('title-artist')
  const [loading, setLoading] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [listTitle, setListTitle] = useState('')
  /** 読み込んだ一覧の出どころ（同じ YouTube のプレイリストなら同じフォルダにまとめる） */
  const [listSource, setListSource] = useState<{ source: 'youtube' | 'list'; sourceId: string | null }>({ source: 'list', sourceId: null })
  /** まとめる先：'new' は新しいフォルダ、それ以外は既存のフォルダの ID */
  const [folderChoice, setFolderChoice] = useState('new')
  const [newFolderName, setNewFolderName] = useState('')
  const [rows, setRows] = useState<Row[] | null>(null)
  const [matching, setMatching] = useState(false)
  /** 照合にかかった時間の実測（残り時間の目安に使う。英語・ローマ字の曲は問い合わせが増えるため） */
  const [pace, setPace] = useState<{ ms: number; count: number }>({ ms: 0, count: 0 })
  const [saving, setSaving] = useState(false)
  /** 自分で検索し直している曲 */
  const [searchKey, setSearchKey] = useState<string | null>(null)
  const controller = useRef<AbortController | null>(null)
  const rowsRef = useRef<Row[] | null>(null)
  useEffect(() => {
    rowsRef.current = rows
  })

  useEffect(() => () => controller.current?.abort(), [])

  const existingSignatures = useMemo(
    () => new Set((archive?.snapshot.music ?? []).map((m) => entryKey(m.title, m.artist))),
    [archive],
  )
  const existingTracks = useMemo(
    () => new Set((archive?.snapshot.music ?? []).map((m) => m.itunesTrackId).filter((t) => t !== null)),
    [archive],
  )
  /** 登録済みの曲の ID（登録時と同じ決め方：iTunes の曲 → 曲名とアーティスト） */
  const knownMusicId = useMemo(() => {
    const music = archive?.snapshot.music ?? []
    const byTrack = new Map(music.filter((m) => m.itunesTrackId !== null).map((m) => [m.itunesTrackId!, m.id]))
    const bySignature = new Map(music.map((m) => [entryKey(m.title, m.artist), m.id]))
    return (r: Row): string | null => {
      const input = toInput(r)
      return (input.itunesTrackId !== null ? byTrack.get(input.itunesTrackId) : undefined) ?? bySignature.get(entryKey(input.title, input.artist)) ?? null
    }
  }, [archive])
  const folders = archive?.snapshot.folders ?? []

  const update = (key: string, patch: Partial<Row>) =>
    setRows((cur) => cur?.map((r) => (r.entry.key === key ? { ...r, ...patch } : r)) ?? cur)

  /** 自分で検索し直した結果を、その曲の行に反映する */
  const resolve = (key: string, res: SearchResolution) => {
    setRows(
      (cur) =>
        cur?.map((r) => {
          if (r.entry.key !== key) return r
          if (res.kind === 'manual') return { ...r, status: 'manual', choice: -1, manual: { title: res.title, artist: res.artist }, include: true }
          const c = res.candidate
          const candidates = [c, ...r.candidates.filter((x) => x.trackId !== c.trackId)]
          // 選んだ曲がアプリに登録済みなら、二重に登録せずフォルダにだけ入れる
          return { ...r, status: existingTracks.has(c.trackId) ? 'existing' : 'chosen', candidates, choice: 0, manual: undefined, include: true }
        }) ?? cur,
    )
    setSearchKey(null)
  }

  /** 1曲ずつ iTunes で照合する（Apple の回数制限に合わせて約3秒間隔） */
  const runMatching = async (list: Row[]) => {
    controller.current?.abort()
    const c = new AbortController()
    controller.current = c
    setMatching(true)
    // 英語・ローマ字のアーティスト名の調べた結果は、この照合のあいだ使い回す
    const artistCache: ArtistCache = new Map()
    for (const row of list) {
      if (c.signal.aborted) break
      if (row.status !== 'waiting') continue
      update(row.entry.key, { status: 'searching' })
      const startedAt = Date.now()
      let result: MatchOutcome | null = null
      let failed = false
      for (let attempt = 0; attempt < 2 && !c.signal.aborted; attempt++) {
        try {
          result = await matchEntry(row.entry, MATCH_DEPS, artistCache, c.signal)
          failed = false
          break
        } catch (e) {
          if ((e as Error).name === 'AbortError') break
          failed = true
          // 混み合っているときは30秒待ってからもう一度だけ試す
          if (e instanceof SongSearchError && e.kind === 'rateLimited' && attempt === 0) await wait(31_000, c.signal)
          else break
        }
      }
      if (c.signal.aborted) {
        update(row.entry.key, { status: 'skipped', choice: -1 })
        break
      }
      if (failed || !result) {
        update(row.entry.key, { status: 'error', choice: -1 })
        continue
      }
      const elapsed = Date.now() - startedAt
      setPace((p) => ({ ms: p.ms + elapsed, count: p.count + 1 }))
      const { best, quality, swapped, candidates } = result
      // 曲名とアーティストを逆に読み取っていたときは、表示と「照合しない」場合の登録内容も直す
      const entry = swapped ? { ...row.entry, title: row.entry.artist, artist: row.entry.title } : row.entry
      if (best && existingTracks.has(best.trackId)) {
        // 登録済みの曲も、チェックしたまま（外していなければ）フォルダに入れる
        update(row.entry.key, { entry, status: 'existing', candidates, choice: 0 })
      } else {
        update(row.entry.key, { entry, status: quality, candidates, choice: best ? 0 : -1, missing: quality === 'none' })
      }
    }
    setMatching(false)
  }

  const stopMatching = () => {
    controller.current?.abort()
    setRows((cur) => cur?.map((r) => (r.status === 'waiting' || r.status === 'searching' ? { ...r, status: 'skipped', choice: -1 } : r)) ?? cur)
    setMatching(false)
  }

  const prepare = (entries: ImportEntry[], title: string, from: { source: 'youtube' | 'list'; sourceId: string | null }) => {
    if (!entries.length) {
      setError('曲が見つかりませんでした。内容を確認してください')
      return
    }
    // 同じプレイリストから作ったフォルダがあれば、そこに追加する
    const same = from.sourceId ? folders.find((x) => x.source === from.source && x.sourceId === from.sourceId) : undefined
    setListSource(from)
    setFolderChoice(same?.id ?? 'new')
    setNewFolderName(from.source === 'youtube' ? title : pastedListName())
    const list: Row[] = dedupeEntries(entries).map((entry) => {
      const exists = existingSignatures.has(entryKey(entry.title, entry.artist))
      return { entry, status: exists ? 'existing' : 'waiting', candidates: [], choice: -1, include: true }
    })
    setListTitle(title)
    setRows(list)
    setPace({ ms: 0, count: 0 })
    void runMatching(list)
  }

  const loadYouTube = async () => {
    setError(null)
    try {
      const id = extractPlaylistId(url)
      setLoading('プレイリストを読み込んでいます…')
      const result = await fetchPlaylist(id, settings?.youtubeApiKey ?? '', {
        onProgress: (n) => setLoading(`プレイリストを読み込んでいます…（${n}曲）`),
      })
      const entries: ImportEntry[] = []
      let skipped = 0
      result.videos.forEach((v, i) => {
        const parsed = parseYouTubeVideo(v.title, v.channel)
        if (!parsed || !parsed.title) {
          skipped++
          return
        }
        entries.push({ key: `y${i}`, title: parsed.title, artist: parsed.artist, source: v.title })
      })
      if (skipped) toast({ message: `削除・非公開の動画${skipped}件は除きました` })
      prepare(entries, result.title, { source: 'youtube', sourceId: id })
    } catch (e) {
      setError(e instanceof YouTubeError ? e.message : `読み込めませんでした：${(e as Error).message}`)
    } finally {
      setLoading(null)
    }
  }

  const loadText = () => {
    setError(null)
    prepare(parseSongList(text, order), '貼り付けた一覧', { source: 'list', sourceId: null })
  }

  const register = async () => {
    if (!rows) return
    const members = folderMembers(rows)
    if (!members.length) return
    if (matching) {
      const ok = await confirm({
        title: '照合の途中です',
        message: 'まだ照合していない曲は、曲名・アーティストだけで登録します。よろしいですか？',
        confirmLabel: '登録する',
      })
      if (!ok) return
      stopMatching()
    }
    setSaving(true)
    try {
      const existing = folderChoice === 'new' ? undefined : folders.find((x) => x.id === folderChoice)
      // 選んだフォルダがこの間に削除されていたら、同じ名前で作り直す
      const target: FolderTarget = existing
        ? { id: existing.id, name: existing.name, source: existing.source, sourceId: existing.sourceId }
        : { name: newFolderName, source: listSource.source, sourceId: listSource.sourceId }
      // 確認のあいだに照合が進んだ分も含め、最新の行の状態で登録内容を作る
      const inputs = folderMembers(rowsRef.current ?? rows).map(toInput)
      const { added, musicIds, folderId } = await addMusicBulk(db, inputs, target)
      const name = existing?.name ?? (newFolderName.trim() || '名前のないフォルダ')
      toast({
        message: added
          ? `${added}曲を登録し、フォルダ「${name}」に${musicIds.length}曲をまとめました`
          : `フォルダ「${name}」に${musicIds.length}曲をまとめました（新しく登録した曲はありません）`,
      })
      navigate(folderId ? `/songs/folders/${folderId}` : '/songs', { replace: true })
    } catch (e) {
      toast({ message: `登録できませんでした：${(e as Error).message}`, tone: 'error' })
    } finally {
      setSaving(false)
    }
  }

  if (!archive || !settings) return <p className={s.loading}>読み込んでいます…</p>

  // ── 2. 確認 ──
  if (rows) {
    const done = rows.filter((r) => !['waiting', 'searching'].includes(r.status)).length
    const remaining = rows.filter((r) => r.status === 'waiting').length
    const members = folderMembers(rows)
    const count = members.filter((r) => r.status !== 'existing').length
    const undecidedCount = rows.filter(undecided).length
    const searching = searchKey ? rows.find((r) => r.entry.key === searchKey) : undefined
    const existingIn = members.length - count
    const targetFolder = folderChoice === 'new' ? undefined : folders.find((x) => x.id === folderChoice)
    // 新しく登録する曲がなく、すべて選んだフォルダに入っているなら、押しても何も変わらない
    const allInFolder =
      count === 0 &&
      targetFolder !== undefined &&
      members.every((r) => {
        const id = knownMusicId(r)
        return id !== null && targetFolder.musicIds.includes(id)
      })
    return (
      <div>
        <PageHeader title="曲をまとめて登録" fallback="/songs" />
        <div className={s.page}>
          <h1 className={s.title}>{listTitle}</h1>
          <p className={s.lead}>
            {rows.length}曲を読み込みました。ジャケット・アルバム・リリース日を取得するため、1曲ずつ iTunes で照合しています。
          </p>
          <div className={s.folderPanel}>
            <label className={f.field}>
              <span className={f.label}>まとめるフォルダ</span>
              <select className={f.select} value={folderChoice} onChange={(e) => setFolderChoice(e.target.value)}>
                <option value="new">新しいフォルダを作る</option>
                {folders.map((x) => (
                  <option key={x.id} value={x.id}>
                    「{x.name}」に追加（{x.musicIds.length}曲）
                  </option>
                ))}
              </select>
            </label>
            {folderChoice === 'new' && (
              <label className={f.field}>
                <span className={f.label}>フォルダの名前</span>
                <input className={f.input} value={newFolderName} maxLength={100} onChange={(e) => setNewFolderName(e.target.value)} />
              </label>
            )}
            <p className={f.hint}>
              チェックした曲が、この一覧の順番でフォルダに入ります。「登録済み」の曲は二重に登録せず、フォルダにだけ入れます。フォルダを削除しても曲は残ります。
            </p>
          </div>
          {matching ? (
            <div className={s.progress} role="status" aria-live="polite">
              <span>
                照合中 {done} / {rows.length}
                {remaining > 0 && `（残り約${Math.max(1, Math.ceil((remaining * (pace.count >= 3 ? pace.ms / pace.count / 1000 : 3.2)) / 60))}分）`}
              </span>
              <button type="button" className={`${f.ghost} ${f.small}`} onClick={stopMatching}>
                照合を止める
              </button>
            </div>
          ) : (
            <p className={s.doneNote}>照合が終わりました。候補を確認し、フォルダに入れる曲にチェックを入れてください。</p>
          )}

          <ul className={s.list}>
            {rows.map((r) => {
              const locked = r.status === 'existing'
              const open = undecided(r)
              const finished = !['waiting', 'searching'].includes(r.status)
              // 登録済みの曲は、アプリに入っている曲そのものを見せる（フォルダに入るのはこの曲）
              const known = locked ? archive.musicById.get(knownMusicId(r) ?? '') : undefined
              const chosen = known ? null : r.choice >= 0 ? r.candidates[r.choice] : null
              return (
                <li key={r.entry.key} className={s.row} data-status={r.status} data-excluded={!r.include || undefined}>
                  {open ? (
                    // 見つからず決めていない曲は、検索して決めるまでチェックを出さない
                    <span className={s.check} aria-hidden="true" />
                  ) : (
                    <label className={s.check}>
                      <input
                        type="checkbox"
                        checked={r.include}
                        onChange={(e) => update(r.entry.key, { include: e.target.checked })}
                        aria-label={locked ? `${r.entry.title}をフォルダに入れる` : `${r.entry.title}を登録する`}
                      />
                    </label>
                  )}
                  <div className={s.body}>
                    <div className={s.source}>
                      {r.entry.title}
                      {r.entry.artist && <span className={s.sourceArtist}>{r.entry.artist}</span>}
                      <span className={s.badge} data-status={r.status}>
                        {STATUS_LABEL[r.status]}
                      </span>
                    </div>
                    {known && (
                      <div className={s.match}>
                        <Artwork music={known} size={40} />
                        <span className={s.matchText}>
                          <span className={s.matchTitle}>{known.title}</span>
                          <span className={s.matchMeta}>
                            {known.artist || 'アーティスト不明'}
                            {known.album && `　${known.album}`}
                          </span>
                        </span>
                      </div>
                    )}
                    {locked && (
                      <p className={s.existingNote}>
                        {r.include
                          ? 'アプリに登録済みの曲です。二重に登録せず、フォルダにだけ入れます'
                          : 'フォルダに入れません（アプリの曲はそのまま残ります）'}
                      </p>
                    )}
                    {chosen ? (
                      <div className={s.match}>
                        <Artwork music={{ ...asMusic(chosen), id: '', createdAt: '', updatedAt: '' }} size={40} />
                        <span className={s.matchText}>
                          <span className={s.matchTitle}>{chosen.title}</span>
                          <span className={s.matchMeta}>
                            {chosen.artist}
                            {chosen.album && `　${chosen.album}`}
                            {chosen.releaseDate && `（${new Date(chosen.releaseDate).getFullYear()}年）`}
                          </span>
                        </span>
                      </div>
                    ) : open ? (
                      <p className={s.openNote}>
                        iTunes で見つかりませんでした。「曲を検索する」で、曲名やアーティスト名を変えて探してください（決めるまで登録しません）
                      </p>
                    ) : (
                      finished &&
                      !locked && (
                        <p className={s.manualNote}>
                          {r.manual
                            ? `ジャケットなしで登録します：${r.manual.title}${r.manual.artist ? `／${r.manual.artist}` : ''}`
                            : '曲名・アーティストだけで登録します（ジャケットなし）'}
                        </p>
                      )
                    )}
                    {r.candidates.length > (nameOnlyAllowed(r) || r.choice < 0 ? 0 : 1) && !locked && (
                      <select
                        className={`${f.select} ${s.choice}`}
                        aria-label={`${r.entry.title}の候補`}
                        value={r.choice}
                        onChange={(e) => {
                          const choice = Number(e.target.value)
                          // 見つからない曲で候補を選んだら、その曲に決めたことにする
                          update(r.entry.key, r.status === 'none' && choice >= 0 ? { choice, status: 'chosen' } : { choice })
                        }}
                      >
                        {r.candidates.map((c, i) => (
                          <option key={c.trackId} value={i}>
                            {c.title}／{c.artist}
                            {c.album ? `（${c.album}）` : ''}
                          </option>
                        ))}
                        {nameOnlyAllowed(r) ? (
                          <option value={-1}>照合しない（曲名・アーティストで登録）</option>
                        ) : (
                          // 見つからなかった曲は、自分で検索しても見つからないときだけジャケットなしで登録できる
                          r.choice < 0 && <option value={-1}>候補から選ぶか、検索してください</option>
                        )}
                      </select>
                    )}
                    {finished && !locked && (
                      <button
                        type="button"
                        className={`${open ? f.button : f.ghost} ${f.small} ${s.searchButton}`}
                        aria-label={`${r.entry.title}を検索する`}
                        onClick={() => setSearchKey(r.entry.key)}
                      >
                        {open ? '曲を検索する' : '別の曲を検索'}
                      </button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
        <div className={s.footer}>
          <p className={s.summary} aria-live="polite">
            フォルダに入れる曲：{members.length}曲
            {members.length > 0 && `（新しく登録 ${count}曲・登録済み ${existingIn}曲）`}
          </p>
          {undecidedCount > 0 && (
            <p className={s.undecided}>
              見つからない曲が{undecidedCount}曲あります。「曲を検索する」で決めるまで、登録もフォルダへの追加もしません。
            </p>
          )}
          <button
            type="button"
            className={f.ghost}
            onClick={() => {
              controller.current?.abort()
              setRows(null)
              setMatching(false)
            }}
          >
            やり直す
          </button>
          <button type="button" className={f.primary} onClick={register} disabled={!members.length || allInFolder || saving}>
            {saving ? '登録しています…' : count ? `${count}曲を登録` : allInFolder ? 'すべてフォルダに入っています' : 'フォルダにまとめる'}
          </button>
        </div>
        {searching && (
          <SongImportSearch
            key={searching.entry.key}
            entry={searching.entry}
            registeredTracks={existingTracks}
            onResolve={(res) => resolve(searching.entry.key, res)}
            onClose={() => setSearchKey(null)}
          />
        )}
      </div>
    )
  }

  // ── 1. 読み込み ──
  return (
    <div>
      <PageHeader title="曲をまとめて登録" fallback="/songs" />
      <div className={s.page}>
        <h1 className={s.title}>曲をまとめて登録</h1>
        <p className={s.lead}>
          プレイリストの曲を、思い出とは別に曲だけ登録します。読み込んだ曲はプレイリストと同じ順番でフォルダにまとまります。登録済みの曲は二重に登録せず、フォルダにだけ入れます。
        </p>
        <div className={f.segmented} role="tablist" style={{ margin: '14px 0 18px' }}>
          <button type="button" role="tab" aria-pressed={source === 'youtube'} onClick={() => setSource('youtube')}>
            YouTube
          </button>
          <button type="button" role="tab" aria-pressed={source === 'text'} onClick={() => setSource('text')}>
            曲名の一覧
          </button>
        </div>

        {source === 'youtube' ? (
          <div className={s.panel}>
            <div className={f.field}>
              <span className={f.label}>YouTube Data API キー</span>
              <YouTubeKeyEditor />
            </div>
            <label className={f.field}>
              <span className={f.label}>プレイリストの URL</span>
              <input
                className={f.input}
                type="url"
                inputMode="url"
                placeholder="https://music.youtube.com/playlist?list=…"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
              <span className={f.hint}>
                YouTube Music のプレイリストで「共有」→「リンクをコピー」した URL を貼り付けてください。公開範囲が「公開」か「限定公開」のプレイリストを読み込めます。
              </span>
            </label>
            <button type="button" className={f.primary} onClick={loadYouTube} disabled={!url.trim() || !settings.youtubeApiKey || loading !== null}>
              読み込む
            </button>
          </div>
        ) : (
          <div className={s.panel}>
            <label className={f.field}>
              <span className={f.label}>曲名の一覧（1行に1曲）</span>
              <textarea
                className={f.textarea}
                style={{ fontFamily: 'var(--font-sans)', minHeight: 180 }}
                placeholder={'チェリー / スピッツ\n夜に駆ける / YOASOBI\nLemon - 米津玄師'}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <span className={f.hint}>「/」「-」「｜」やタブで区切ります。番号や再生時間は無視します。アーティストがない行は曲名だけで照合します。</span>
            </label>
            <div className={f.field}>
              <span className={f.label}>各行の順番</span>
              <div className={f.segmented} role="group" aria-label="各行の順番">
                <button type="button" aria-pressed={order === 'title-artist'} onClick={() => setOrder('title-artist')}>
                  曲名 / アーティスト
                </button>
                <button type="button" aria-pressed={order === 'artist-title'} onClick={() => setOrder('artist-title')}>
                  アーティスト / 曲名
                </button>
              </div>
            </div>
            <button type="button" className={f.primary} onClick={loadText} disabled={!text.trim()}>
              読み込む
            </button>
          </div>
        )}
        {loading && (
          <p className={s.status} role="status">
            {loading}
          </p>
        )}
        {error && <p className={s.error}>{error}</p>}
      </div>
    </div>
  )
}
