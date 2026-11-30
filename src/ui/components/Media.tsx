/** ジャケット画像と写真のサムネイル（画面に入ったときだけ読み込む） */
import { useRef, useState } from 'react'
import type { Music, Photo } from '../../domain/types'
import { artworkAt } from '../../services/songSearch'
import { useInView, usePhotoUrl } from '../hooks/media'
import { ownArtworkOf, useArchive } from '../state/archive'
import s from './Media.module.css'

export function Artwork({ music, size = 48 }: { music: Music | null | undefined; size?: number }) {
  const archive = useArchive()
  const ref = useRef<HTMLSpanElement>(null)
  const visible = useInView(ref)
  const own = music && archive ? ownArtworkOf(archive, music) : null
  const ownUrl = usePhotoUrl(own?.id, 'thumb', visible)
  const [failed, setFailed] = useState<string | null>(null)
  const px = size <= 60 ? 160 : size <= 120 ? 300 : 600
  const remote = music ? artworkAt(music.artworkUrl, px) : null
  const src = own ? ownUrl : remote && failed !== remote ? remote : null
  return (
    <span ref={ref} className={s.artwork} style={{ width: size, height: size }} aria-hidden="true">
      {src && visible ? (
        <img
          src={src}
          alt=""
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => remote && setFailed(remote)}
        />
      ) : (
        <span className={s.record} />
      )}
    </span>
  )
}

export function PhotoThumb({
  photo,
  size,
  variant = 'thumb',
  className,
  alt = '',
}: {
  photo: Photo | null | undefined
  size?: number
  variant?: 'thumb' | 'full'
  className?: string
  alt?: string
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const visible = useInView(ref)
  const url = usePhotoUrl(photo?.id, variant, visible)
  return (
    <span
      ref={ref}
      className={`${s.photo} ${className ?? ''}`}
      style={size ? { width: size, height: size } : undefined}
    >
      {url ? <img src={url} alt={alt} decoding="async" /> : null}
    </span>
  )
}
