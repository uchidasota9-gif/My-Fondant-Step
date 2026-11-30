/**
 * 写真の編集（追加・削除・並び替え・代表写真の指定）と、全画面表示。
 * 追加した写真はすぐに縮小して端末に保存し、入力途中でも失われないようにする。
 */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { db } from '../../db/db'
import { addPhoto } from '../../db/repo'
import type { Photo, PhotoOwnerType } from '../../domain/types'
import { processImage } from '../../services/image'
import { usePhotoUrl } from '../hooks/media'
import f from '../styles/forms.module.css'
import { useArchive } from '../state/archive'
import { useFeedback } from './Feedback'
import { Icon } from './Icon'
import { PhotoThumb } from './Media'
import s from './Photos.module.css'

/** 選ばれたファイルを処理して保存し、写真の ID を返す */
export async function importPhotos(
  files: File[],
  ownerType: PhotoOwnerType,
  ownerId: string,
  onProgress: (done: number, total: number) => void,
): Promise<{ ids: string[]; failed: number }> {
  const ids: string[] = []
  let failed = 0
  for (let i = 0; i < files.length; i++) {
    onProgress(i, files.length)
    try {
      const image = await processImage(files[i])
      const photo = await addPhoto(db, ownerType, ownerId, image)
      ids.push(photo.id)
    } catch {
      failed++
    }
  }
  onProgress(files.length, files.length)
  return { ids, failed }
}

export function PhotoEditor({
  photoIds,
  coverPhotoId,
  onChange,
  onAdd,
  ownerType,
  ownerId,
  max,
  allowCover = true,
}: {
  photoIds: string[]
  coverPhotoId: string | null
  onChange: (photoIds: string[], coverPhotoId: string | null) => void
  /** 追加した写真の ID（処理に時間がかかるため、親の最新の状態に追記すること） */
  onAdd: (photoIds: string[]) => void
  /** 新しく追加する写真の所有者（入力途中は下書き） */
  ownerType: PhotoOwnerType
  ownerId: string
  max?: number
  allowCover?: boolean
}) {
  const archive = useArchive()
  const { toast } = useFeedback()
  const input = useRef<HTMLInputElement>(null)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const photoById = new Map((archive?.snapshot.photos ?? []).map((p) => [p.id, p]))
  const effectiveCover = coverPhotoId && photoIds.includes(coverPhotoId) ? coverPhotoId : (photoIds[0] ?? null)
  const canAdd = max === undefined || photoIds.length < max

  const onFiles = async (list: FileList | null) => {
    if (!list?.length) return
    const files = Array.from(list).slice(0, max === undefined ? undefined : max - photoIds.length)
    const { ids, failed } = await importPhotos(files, ownerType, ownerId, (done, total) => setProgress({ done, total }))
    setProgress(null)
    if (input.current) input.current.value = ''
    if (ids.length) onAdd(ids)
    if (failed) toast({ message: `${failed}枚の写真を読み込めませんでした`, tone: 'error' })
  }

  const move = (index: number, delta: number) => {
    const next = [...photoIds]
    const [item] = next.splice(index, 1)
    next.splice(index + delta, 0, item)
    onChange(next, coverPhotoId)
  }

  return (
    <div>
      {photoIds.length > 0 && (
        <ul className={s.grid}>
          {photoIds.map((id, i) => (
            <li key={id} className={s.cell}>
              <PhotoThumb photo={photoById.get(id)} className={s.thumb} />
              {allowCover && id === effectiveCover && <span className={s.coverMark}>代表</span>}
              <div className={s.tools}>
                {allowCover && id !== effectiveCover && (
                  <button type="button" onClick={() => onChange(photoIds, id)} aria-label="代表写真にする" title="代表写真にする">
                    <Icon name="star" size={16} />
                  </button>
                )}
                {i > 0 && (
                  <button type="button" onClick={() => move(i, -1)} aria-label="前へ移動">
                    <Icon name="left" size={16} />
                  </button>
                )}
                {i < photoIds.length - 1 && (
                  <button type="button" onClick={() => move(i, 1)} aria-label="後ろへ移動">
                    <Icon name="right" size={16} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    onChange(
                      photoIds.filter((x) => x !== id),
                      coverPhotoId === id ? null : coverPhotoId,
                    )
                  }
                  aria-label="この写真を外す"
                >
                  <Icon name="close" size={16} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {progress && (
        <p className={f.hint} aria-live="polite">
          写真を処理しています（{progress.done}/{progress.total}）…
        </p>
      )}
      {canAdd && (
        <label className={`${f.button} ${f.small}`} style={{ marginTop: 8 }}>
          <Icon name="photo" size={16} />
          写真を追加
          <input
            ref={input}
            type="file"
            accept="image/*"
            multiple={max === undefined || max > 1}
            className="visually-hidden"
            onChange={(e) => onFiles(e.target.files)}
            disabled={progress !== null}
          />
        </label>
      )}
      {photoIds.length > 1 && allowCover && (
        <p className={f.hint} style={{ marginTop: 8 }}>
          ☆で代表写真（タイムラインに表示する1枚）を選べます。外した写真は保存時に削除されます。
        </p>
      )}
    </div>
  )
}

/** 写真の全画面表示（左右に移動できる） */
export function Lightbox({ photos, index, onClose }: { photos: Photo[]; index: number; onClose: () => void }) {
  const [current, setCurrent] = useState(index)
  const photo = photos[current]
  const url = usePhotoUrl(photo?.id, 'full')
  const touchX = useRef<number | null>(null)
  useEffect(() => {
    document.body.classList.add('has-sheet')
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowRight') setCurrent((c) => Math.min(photos.length - 1, c + 1))
      if (e.key === 'ArrowLeft') setCurrent((c) => Math.max(0, c - 1))
    }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.classList.remove('has-sheet')
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose, photos.length])
  if (!photo) return null
  return createPortal(
    <div
      className={s.lightbox}
      role="dialog"
      aria-modal="true"
      aria-label="写真"
      onTouchStart={(e) => (touchX.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        if (touchX.current === null) return
        const dx = e.changedTouches[0].clientX - touchX.current
        if (dx < -50) setCurrent((c) => Math.min(photos.length - 1, c + 1))
        if (dx > 50) setCurrent((c) => Math.max(0, c - 1))
        touchX.current = null
      }}
    >
      <div className={s.lightboxBar}>
        <span>
          {current + 1} / {photos.length}
        </span>
        <button type="button" onClick={onClose}>
          閉じる
        </button>
      </div>
      <div className={s.lightboxStage} onClick={onClose}>
        {url && <img src={url} alt="" onClick={(e) => e.stopPropagation()} />}
      </div>
      {photos.length > 1 && (
        <div className={s.lightboxNav}>
          <button type="button" disabled={current === 0} onClick={() => setCurrent((c) => c - 1)} aria-label="前の写真">
            <Icon name="left" />
          </button>
          <button
            type="button"
            disabled={current === photos.length - 1}
            onClick={() => setCurrent((c) => c + 1)}
            aria-label="次の写真"
          >
            <Icon name="right" />
          </button>
        </div>
      )}
    </div>,
    document.body,
  )
}

/** 詳細ページのギャラリー */
export function Gallery({ photos, coverPhotoId }: { photos: Photo[]; coverPhotoId: string | null }) {
  const [open, setOpen] = useState<number | null>(null)
  if (!photos.length) return null
  const cover = photos.find((p) => p.id === coverPhotoId) ?? photos[0]
  const ordered = [cover, ...photos.filter((p) => p.id !== cover.id)]
  return (
    <>
      <div className={s.gallery} data-count={Math.min(ordered.length, 4)}>
        {ordered.map((p, i) => (
          <button
            key={p.id}
            type="button"
            className={i === 0 ? s.galleryHero : s.galleryItem}
            onClick={() => setOpen(photos.indexOf(p))}
            aria-label={`写真 ${i + 1} を大きく表示`}
          >
            <PhotoThumb photo={p} variant={i === 0 ? 'full' : 'thumb'} className={s.galleryImg} />
          </button>
        ))}
      </div>
      {open !== null && <Lightbox photos={photos} index={open} onClose={() => setOpen(null)} />}
    </>
  )
}
