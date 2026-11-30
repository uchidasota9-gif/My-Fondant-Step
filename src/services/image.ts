/**
 * 写真の縮小とサムネイル生成（ブラウザ標準機能のみ）。
 * - 保存用：長辺2048px の JPEG
 * - サムネイル：長辺480px の JPEG
 * キャンバスに描き直すため、位置情報などの撮影データ（EXIF）は保存されない。
 */
import type { ProcessedImage } from '../db/repo'

export const FULL_MAX = 2048
export const THUMB_MAX = 480

type Source = { image: CanvasImageSource; width: number; height: number; close: () => void }

async function decode(file: Blob): Promise<Source> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
      return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() }
    } catch {
      // 一部の形式・古いブラウザでは img 要素で読み込む
    }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.decoding = 'async'
    img.src = url
    await img.decode()
    return { image: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) }
  } catch {
    URL.revokeObjectURL(url)
    throw new Error('この画像は読み込めませんでした。JPEG・PNG・HEIC などの写真を選んでください')
  }
}

function draw(source: CanvasImageSource, w: number, h: number, max: number): HTMLCanvasElement {
  const scale = Math.min(1, max / Math.max(w, h))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(w * scale))
  canvas.height = Math.max(1, Math.round(h * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('画像を処理できませんでした（メモリ不足の可能性があります）')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
  return canvas
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) reject(new Error('画像を変換できませんでした'))
        else blob.arrayBuffer().then(resolve, reject)
      },
      'image/jpeg',
      quality,
    )
  })
}

export async function processImage(file: Blob): Promise<ProcessedImage> {
  const source = await decode(file)
  try {
    const fullCanvas = draw(source.image, source.width, source.height, FULL_MAX)
    // サムネイルは縮小済みの画像から作る（段階的に縮小して画質を保つ）
    const thumbCanvas = draw(fullCanvas, fullCanvas.width, fullCanvas.height, THUMB_MAX)
    const [full, thumb] = await Promise.all([toJpeg(fullCanvas, 0.85), toJpeg(thumbCanvas, 0.8)])
    const result = { full, thumb, width: fullCanvas.width, height: fullCanvas.height }
    fullCanvas.width = fullCanvas.height = 0
    thumbCanvas.width = thumbCanvas.height = 0
    return result
  } finally {
    source.close()
  }
}
