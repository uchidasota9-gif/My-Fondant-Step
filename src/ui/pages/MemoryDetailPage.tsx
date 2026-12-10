/** 思い出の詳細 */
import { type CSSProperties, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { db } from '../../db/db'
import { addGroupMembers, deleteMemory, linkMusic, removeGroupMember, restoreMusicLinks, unlinkMusic } from '../../db/repo'
import { formatFuzzyDate } from '../../domain/fuzzyDate'
import { formatGrade } from '../../domain/grade'
import { useFeedback } from '../components/Feedback'
import { Icon } from '../components/Icon'
import { Artwork } from '../components/Media'
import { PageHeader } from '../components/PageHeader'
import { Gallery } from '../components/Photos'
import { useArtworkColor } from '../hooks/artworkColor'
import { useShowList, useSplitView } from '../layout/splitView'
import { Sheet } from '../components/Sheet'
import { SongPicker } from '../components/SongPicker'
import { useArchive } from '../state/archive'
import { useDeletedToast } from '../hooks/undoDelete'
import { deletionNote, useSyncLinked } from '../state/sync'
import f from '../styles/forms.module.css'
import { PositionPanel } from '../timeline/PositionPanel'
import s from './DetailPage.module.css'

export function MemoryDetailPage() {
  const { id = '' } = useParams()
  const archive = useArchive()
  const navigate = useNavigate()
  const { toast, confirm } = useFeedback()
  const linked = useSyncLinked()
  const deletedToast = useDeletedToast()
  const [songPicker, setSongPicker] = useState(false)
  const [groupSheet, setGroupSheet] = useState(false)
  const view = useSplitView()
  const showList = useShowList()
  const firstSong = archive?.songsByMemory.get(id)?.[0]
  // 代表曲のジャケットの色で、タイトルと日付を彩る
  const color = useArtworkColor(firstSong ? archive?.musicById.get(firstSong.musicId) : null)
  if (!archive) return <p className={s.loading}>読み込んでいます…</p>
  const memory = archive.memoryById.get(id)
  if (!memory) {
    return (
      <div>
        <PageHeader />
        <p className={s.loading}>この思い出は見つかりません（削除された可能性があります）。</p>
      </div>
    )
  }
  const songs = archive.songsByMemory.get(id) ?? []
  const groupLinks = archive.groupLinksByMemory.get(id) ?? []
  const photos = (archive.photosByOwner.get(id) ?? []).filter((p) => p.ownerType === 'memory')
  const grade = formatGrade(memory.grade)

  const remove = async () => {
    const ok = await confirm({
      title: `「${memory.title}」を削除しますか？`,
      message: (
        <>
          <p>文章・写真{photos.length ? `（${photos.length}枚）` : ''}・前後関係の指定も削除されます。関連付けた曲とグループは削除されません。</p>
          <p>{deletionNote(linked)}</p>
        </>
      ),
      confirmLabel: '削除する',
      danger: true,
    })
    if (!ok) return
    const trashId = await deleteMemory(db, id)
    deletedToast('削除しました', trashId)
    navigate('/', { replace: true })
  }

  return (
    <article style={color ? ({ '--memory-tone': color.tone } as CSSProperties) : undefined}>
      <PageHeader
        actions={
          <Link to={`/memory/${id}/edit`} className={`${f.button} ${f.small}`}>
            編集
          </Link>
        }
      />
      <div className={s.content}>
        <p className={s.date}>{formatFuzzyDate(memory.date)}</p>
        <h1 className={s.title}>{memory.title}</h1>

        <Gallery photos={photos} coverPhotoId={memory.coverPhotoId} />

        {memory.body ? (
          <div className={s.body}>{memory.body}</div>
        ) : (
          <div className={s.later}>
            <p>文章・写真・期間グループ・当時のこと（学年・年齢・所属・場所）は、あとから追加できます。</p>
            <Link to={`/memory/${id}/edit`} className={`${f.button} ${f.small}`}>
              詳しく書く
            </Link>
          </div>
        )}

        {(grade || memory.age || memory.affiliations.length > 0 || memory.place) && (
          <dl className={s.facts}>
            {(grade || memory.age) && (
              <div>
                <dt>当時</dt>
                <dd>{[grade, memory.age && `${memory.age.replace(/歳$/, '')}歳`].filter(Boolean).join('　')}</dd>
              </div>
            )}
            {memory.affiliations.length > 0 && (
              <div>
                <dt>所属</dt>
                <dd>{memory.affiliations.join('、')}</dd>
              </div>
            )}
            {memory.place && (
              <div>
                <dt>場所</dt>
                <dd>{memory.place}</dd>
              </div>
            )}
          </dl>
        )}

        <section className={s.section}>
          <h2 className={s.sectionTitle}>
            曲
            <button type="button" className={`${f.ghost} ${f.small}`} onClick={() => setSongPicker(true)}>
              <Icon name="plus" size={14} />
              追加
            </button>
          </h2>
          {songs.length === 0 ? (
            <p className={s.noSong}>曲が設定されていません。「追加」から曲を選んでください。</p>
          ) : (
            <ul className={s.songs}>
              {songs.map((link) => {
                const music = archive.musicById.get(link.musicId)
                if (!music) return null
                return (
                  <li key={link.id} className={s.songItem}>
                    <Link to={`/songs/${music.id}`} className={s.songLink}>
                      <Artwork music={music} size={52} />
                      <span className={s.songText}>
                        <span className={s.songTitle}>{music.title}</span>
                        <span className={s.songArtist}>{music.artist || 'アーティスト不明'}</span>
                      </span>
                    </Link>
                    <button
                      type="button"
                      className={`${f.ghost} ${f.small}`}
                      onClick={async () => {
                        if (songs.length <= 1) {
                          toast({
                            message: '思い出には曲が1曲以上必要です。別の曲を追加してから解除してください',
                            tone: 'error',
                          })
                          return
                        }
                        await unlinkMusic(db, link.id)
                        toast({
                          message: `「${music.title}」との関連付けを解除しました（曲は残っています）`,
                          action: { label: '元に戻す', onClick: () => restoreMusicLinks(db, [link]) },
                        })
                      }}
                    >
                      解除
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </section>

        <section className={s.section}>
          <h2 className={s.sectionTitle}>
            期間グループ
            <button type="button" className={`${f.ghost} ${f.small}`} onClick={() => setGroupSheet(true)}>
              変更
            </button>
          </h2>
          {groupLinks.length === 0 ? (
            <p className={s.none}>どのグループにも入っていません。</p>
          ) : (
            <div className={f.chips}>
              {groupLinks.map((l) => {
                const g = archive.groupById.get(l.groupId)
                return g ? (
                  <Link key={l.id} to={`/groups/${g.id}`} className={f.chip}>
                    {g.name}
                  </Link>
                ) : null
              })}
            </div>
          )}
        </section>

        <section className={s.section}>
          <h2 className={s.sectionTitle}>
            タイムライン上の位置
            <Link
              to={`/?focus=${id}`}
              className={`${f.ghost} ${f.small}`}
              onClick={(e) => {
                // PC の画面では、この詳細を開いたまま中央の年表を動かす
                if (!view.wide) return
                e.preventDefault()
                if (view.listSection === 'timeline') {
                  document.querySelector(`[data-memory-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
                } else {
                  showList(`/?focus=${id}`)
                }
              }}
            >
              タイムラインで見る
            </Link>
          </h2>
          <PositionPanel archive={archive} memoryId={id} />
        </section>

        <div className={s.dangerZone}>
          <button type="button" className={f.danger} onClick={remove}>
            この思い出を削除
          </button>
        </div>
      </div>

      <SongPicker
        open={songPicker}
        onClose={() => setSongPicker(false)}
        excludeIds={songs.map((l) => l.musicId)}
        onPick={async (musicId) => {
          setSongPicker(false)
          const { added } = await linkMusic(db, id, musicId)
          toast({ message: added ? '曲を追加しました。聴き始めた日は「編集」から記録できます' : 'すでに追加されています' })
        }}
      />

      <Sheet open={groupSheet} onClose={() => setGroupSheet(false)} title="期間グループ">
        {archive.snapshot.groups.length === 0 ? (
          <p className={s.none}>
            まだグループがありません。<Link to="/groups/new">グループを作成</Link>
          </p>
        ) : (
          <div className={f.chips}>
            {archive.snapshot.groups.map((g) => {
              const on = groupLinks.some((l) => l.groupId === g.id)
              return (
                <button
                  key={g.id}
                  type="button"
                  className={f.chip}
                  aria-pressed={on}
                  onClick={() => (on ? removeGroupMember(db, g.id, id) : addGroupMembers(db, g.id, [id]))}
                >
                  {g.name}
                </button>
              )
            })}
          </div>
        )}
      </Sheet>
    </article>
  )
}
