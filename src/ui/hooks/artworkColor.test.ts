import { describe, expect, it } from 'vitest'
import { dominantColor } from './artworkColor'

function pixels(colors: [number, number, number][], each = 50): Uint8ClampedArray {
  const out: number[] = []
  for (const [r, g, b] of colors) for (let i = 0; i < each; i++) out.push(r, g, b, 255)
  return new Uint8ClampedArray(out)
}

describe('ジャケットの代表色', () => {
  it('鮮やかな色の色相を拾い、文字用の濃い色と背景用の淡い色を返す', () => {
    const c = dominantColor(pixels([[30, 120, 220], [250, 250, 250]]))!
    const hue = Number(/hsl\((\d+)/.exec(c.tone)![1])
    expect(hue).toBeGreaterThan(200)
    expect(hue).toBeLessThan(220)
    expect(c.tone).toMatch(/36%\)$/)
    expect(c.wash).toMatch(/92%\)$/)
  })

  it('ほぼ無彩色のジャケットは控えめな灰色系にする', () => {
    const c = dominantColor(pixels([[20, 20, 20], [240, 240, 240], [128, 128, 128]]))!
    expect(c.tone).toMatch(/ 6% 36%\)$/)
  })

  it('透明な画像は null', () => {
    expect(dominantColor(new Uint8ClampedArray([0, 0, 0, 0]))).toBeNull()
  })
})
