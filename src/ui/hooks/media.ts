/**
 * 写真の表示用 URL（IndexedDB の画像データ → blob: URL）。
 * 画面に入った写真だけを読み込み、読み込んだ URL は一定数まで使い回す。
 */
import { type RefObject, useEffect, useState } from 'react'
import { db } from '../../db/db'

type Variant = 'thumb' | 'full'

const LIMIT: Record<Variant, number> = { thumb: 400, full: 12 }
const cache: Record<Variant, Map<string, string>> = { thumb: new Map(), full: new Map() }
const pending = new Map<string, Promise<string | null>>()

function remember(variant: Variant, id: string, url: string) {
  const map = cache[variant]
  map.set(id, url)
  while (map.size > LIMIT[variant]) {
    const [oldId, oldUrl] = map.entries().next().value as [string, string]
    map.delete(oldId)
    URL.revokeObjectURL(oldUrl)
  }
}

export function loadPhotoUrl(id: string, variant: Variant): Promise<string | null> {
  const hit = cache[variant].get(id)
  if (hit) {
    // 最近使ったものとして並べ直す
    cache[variant].delete(id)
    cache[variant].set(id, hit)
    return Promise.resolve(hit)
  }
  const key = `${variant}:${id}`
  const existing = pending.get(key)
  if (existing) return existing
  const task = db.photoData
    .get(id)
    .then((data) => {
      if (!data) return null
      const url = URL.createObjectURL(new Blob([variant === 'thumb' ? data.thumb : data.full], { type: 'image/jpeg' }))
      remember(variant, id, url)
      return url
    })
    .catch(() => null)
    .finally(() => pending.delete(key))
  pending.set(key, task)
  return task
}

export function usePhotoUrl(id: string | null | undefined, variant: Variant, enabled = true): string | null {
  const [url, setUrl] = useState<string | null>(() => (id ? (cache[variant].get(id) ?? null) : null))
  useEffect(() => {
    if (!id || !enabled) return
    let alive = true
    loadPhotoUrl(id, variant).then((u) => alive && setUrl(u))
    return () => {
      alive = false
    }
  }, [id, variant, enabled])
  return id ? url : null
}

/** 要素が画面（の少し先）に入ったら true */
export function useInView(ref: RefObject<Element | null>, rootMargin = '600px 0px'): boolean {
  const [inView, setInView] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || inView) return
    if (typeof IntersectionObserver === 'undefined') {
      setInView(true)
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true)
          io.disconnect()
        }
      },
      { rootMargin },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [ref, rootMargin, inView])
  return inView
}
