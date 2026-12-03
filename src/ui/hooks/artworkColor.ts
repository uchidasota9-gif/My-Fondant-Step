/**
 * ジャケット画像の代表色。曲のページの色づけなどに使う。
 * Apple の画像は表示に使うだけで保存しない条件のため、色も保存せず表示のたびに計算する（メモリ上のみ）。
 */
import { useEffect, useState } from 'react'
import type { Music } from '../../domain/types'
import { artworkAt } from '../../services/songSearch'
import { ownArtworkOf, useArchive } from '../state/archive'
import { usePhotoUrl } from './media'

export interface ArtworkColor {
  /** 白地の上で文字や線に使える濃さの色 */
  tone: string
  /** 背景に敷くごく淡い色 */
  wash: string
  /** 罫線などに使う淡い色 */
  line: string
}

const cache = new Map<string, ArtworkColor | null>()

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255
  g /= 255
  b /= 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0)
  else if (max === g) h = (b - r) / d + 2
  else h = (r - g) / d + 4
  return [h * 60, s, l]
}

/** 画素から代表色を求める（彩度の高い色を重く、真っ白・真っ黒に近い色は軽く扱う） */
export function dominantColor(pixels: Uint8ClampedArray): ArtworkColor | null {
  let sx = 0
  let sy = 0
  let ss = 0
  let weight = 0
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue
    const [h, s, l] = rgbToHsl(pixels[i], pixels[i + 1], pixels[i + 2])
    const w = (0.15 + s) * (l < 0.08 || l > 0.94 ? 0.2 : 1)
    // 色相は円周上の値なので、ベクトルとして平均する
    sx += Math.cos((h * Math.PI) / 180) * w * s
    sy += Math.sin((h * Math.PI) / 180) * w * s
    ss += s * w
    weight += w
  }
  if (weight === 0) return null
  const hue = ((Math.atan2(sy, sx) * 180) / Math.PI + 360) % 360
  const sat = Math.min(1, ss / weight)
  // ほぼ無彩色のジャケットは、灰色系で控えめに
  const s = sat < 0.12 ? 6 : Math.round(Math.min(58, Math.max(28, sat * 100)))
  const h = Math.round(hue)
  return {
    tone: `hsl(${h} ${s}% 36%)`,
    wash: `hsl(${h} ${Math.min(s, 50)}% 92%)`,
    line: `hsl(${h} ${Math.min(s, 40)}% 84%)`,
  }
}

function computeFromUrl(url: string): Promise<ArtworkColor | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.referrerPolicy = 'no-referrer'
    img.decoding = 'async'
    img.onload = () => {
      try {
        const size = 24
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = size
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx) return resolve(null)
        ctx.drawImage(img, 0, 0, size, size)
        resolve(dominantColor(ctx.getImageData(0, 0, size, size).data))
      } catch {
        resolve(null)
      }
    }
    img.onerror = () => resolve(null)
    img.src = url
  })
}

/** @param enabled false の間は読み込まない（画面に入ってから計算するため） */
export function useArtworkColor(music: Music | null | undefined, enabled = true): ArtworkColor | null {
  const archive = useArchive()
  const own = music && archive ? ownArtworkOf(archive, music) : null
  const ownUrl = usePhotoUrl(own?.id, 'thumb', enabled)
  const url = !enabled ? null : own ? ownUrl : music ? artworkAt(music.artworkUrl, 100) : null
  const [color, setColor] = useState<ArtworkColor | null>(() => (url ? (cache.get(url) ?? null) : null))
  useEffect(() => {
    if (!url) return
    if (cache.has(url)) {
      setColor(cache.get(url) ?? null)
      return
    }
    let alive = true
    computeFromUrl(url).then((c) => {
      cache.set(url, c)
      if (alive) setColor(c)
    })
    return () => {
      alive = false
    }
  }, [url])
  return url ? color : null
}
