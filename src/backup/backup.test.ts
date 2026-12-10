import { strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { addPhoto, cleanupOrphans, deleteMemory, loadSnapshot, saveMemory, saveMusic } from '../db/repo'
import { deleteTrashEntries, restoreFromTrash } from '../db/trash'
import { fakeImage, freshDb, memoryInput, seedArchive } from '../test/fixtures'
import { createBackup } from './export'
import { applyImport, BackupError, planImport, readBackupFiles, readLocalState, stableStringify } from './restore'
import type { ArchiveDB } from '../db/db'

async function restoreInto(db: ArchiveDB, files: File[], mode: 'replace' | 'merge', policy: 'newer' | 'local' | 'backup' = 'newer') {
  const parsed = await readBackupFiles(files)
  const plan = planImport(await readLocalState(db), parsed, mode, policy)
  await applyImport(db, plan, parsed)
  return { parsed, plan }
}

async function photoBytes(db: ArchiveDB) {
  const rows = await db.photoData.toArray()
  return Object.fromEntries(rows.map((r) => [r.id, [Array.from(new Uint8Array(r.full)), Array.from(new Uint8Array(r.thumb))]]))
}

describe('バックアップと復元（往復）', () => {
  it('全データと写真が完全に一致して復元される', async () => {
    const source = freshDb()
    await seedArchive(source)
    const { files, counts } = await createBackup(source)
    expect(files).toHaveLength(1)
    expect(files[0].name).toMatch(/^fondant-step-backup-\d{8}-\d{4}\.zip$/)
    expect(counts).toEqual({ memories: 3, music: 2, groups: 1, photos: 2 })

    const target = freshDb()
    await restoreInto(target, files, 'replace')
    const a = await loadSnapshot(source)
    const b = await loadSnapshot(target)
    for (const key of Object.keys(a) as (keyof typeof a)[]) {
      const sort = (rows: { id: string }[]) => [...rows].sort((x, y) => x.id.localeCompare(y.id))
      expect(stableStringify(sort(b[key]))).toBe(stableStringify(sort(a[key])))
    }
    expect(await photoBytes(target)).toEqual(await photoBytes(source))
    expect((await target.settings.get('seasonTheme'))?.value).toBe('spring')
  })

  it('大きい場合は複数ファイルに分割され、すべて選べば復元できる', async () => {
    const source = freshDb()
    await seedArchive(source)
    const extra = await saveMemory(source, memoryInput({ title: '写真の多い日' }))
    const pids = []
    for (let i = 0; i < 5; i++) pids.push((await addPhoto(source, 'memory', extra.id, fakeImage(100 + i, 4000))).id)
    const { files } = await createBackup(source, { partLimit: 9000 })
    expect(files.length).toBeGreaterThan(2)
    expect(files[0].name).toContain(`part1of${files.length}`)

    await expect(readBackupFiles(files.slice(1))).rejects.toThrow(/1番目のファイル/)
    await expect(readBackupFiles([files[0], files[0]])).rejects.toThrow(/2回/)

    const target = freshDb()
    await restoreInto(target, [...files].reverse(), 'replace')
    expect(await target.photos.count()).toBe(7)
    expect(await photoBytes(target)).toEqual(await photoBytes(source))
  })
})

describe('壊れたバックアップの扱い', () => {
  it('ZIP でないファイル・別のアプリのファイルは拒否する', async () => {
    await expect(readBackupFiles([new File([strToU8('hello')], 'a.zip')])).rejects.toBeInstanceOf(BackupError)
    const other = zipSync({ 'manifest.json': strToU8(JSON.stringify({ format: 'other' })) })
    await expect(readBackupFiles([new File([other as Uint8Array<ArrayBuffer>], 'b.zip')])).rejects.toThrow(/Fondant Step/)
  })

  it('新しい形式のバックアップは拒否する', async () => {
    const source = freshDb()
    await seedArchive(source)
    const { files } = await createBackup(source)
    const entries = unzipSync(new Uint8Array(await files[0].arrayBuffer()))
    const manifest = JSON.parse(new TextDecoder().decode(entries['manifest.json']))
    manifest.formatVersion = 99
    entries['manifest.json'] = strToU8(JSON.stringify(manifest))
    await expect(readBackupFiles([new File([zipSync(entries) as Uint8Array<ArrayBuffer>], 'x.zip')])).rejects.toThrow(/新しいバージョン/)
  })

  it('本体が改ざん・破損していれば拒否し、写真の破損は警告して除外する', async () => {
    const source = freshDb()
    const ids = await seedArchive(source)
    const { files } = await createBackup(source)
    const entries = unzipSync(new Uint8Array(await files[0].arrayBuffer()))

    const brokenData = { ...entries, 'data.json': strToU8('{"memories": []}') }
    await expect(readBackupFiles([new File([zipSync(brokenData) as Uint8Array<ArrayBuffer>], 'x.zip')])).rejects.toThrow(/data\.json/)

    const brokenPhoto = { ...entries, [`photos/${ids.p1}.jpg`]: new Uint8Array([1, 2, 3]) }
    const parsed = await readBackupFiles([new File([zipSync(brokenPhoto) as Uint8Array<ArrayBuffer>], 'x.zip')])
    expect(parsed.data.photos.map((p) => p.id)).toEqual([ids.p2])
    expect(parsed.warnings.join()).toMatch(/写真1枚/)
  })
})

describe('上書きと追加', () => {
  it('同じバックアップを追加しても重複しない', async () => {
    const db = freshDb()
    await seedArchive(db)
    const { files } = await createBackup(db)
    const before = await loadSnapshot(db)
    const { plan } = await restoreInto(db, files, 'merge')
    const after = await loadSnapshot(db)
    expect(after.memories).toHaveLength(before.memories.length)
    expect(after.memoryMusic).toHaveLength(before.memoryMusic.length)
    expect(after.photos).toHaveLength(before.photos.length)
    expect(plan.stats.added.memories).toBe(0)
    expect(plan.stats.identical).toBeGreaterThan(0)
  })

  it('別の端末のデータを追加でき、同じ iTunes の曲は1つにまとめる', async () => {
    const phoneA = freshDb()
    await seedArchive(phoneA)
    const { files } = await createBackup(phoneA)

    const phoneB = freshDb()
    const sameSong = await saveMusic(phoneB, {
      title: 'チェリー',
      artist: 'スピッツ',
      album: 'インディゴ地平線',
      source: 'itunes',
      itunesTrackId: 1440747285,
      artworkUrl: null,
      trackViewUrl: null,
      releaseDate: null,
    })
    await saveMemory(phoneB, memoryInput({ title: 'Bの思い出', songs: [{ musicId: sameSong }] }))

    const { plan } = await restoreInto(phoneB, files, 'merge')
    expect(plan.stats.mergedMusic).toBe(1)
    const s = await loadSnapshot(phoneB)
    expect(s.memories).toHaveLength(4)
    expect(s.music).toHaveLength(2)
    // A の思い出の曲の関連は、B の既存の曲を指している
    expect(s.memoryMusic.filter((l) => l.musicId === sameSong)).toHaveLength(3)
    expect(new Set(s.memoryMusic.map((l) => l.musicId)).size).toBe(2)
    expect(await phoneB.photoData.count()).toBe(2)
  })

  it('同じIDで内容が違う場合は、指定に応じて新しい方・手元・バックアップを優先する', async () => {
    const db = freshDb()
    const ids = await seedArchive(db)
    const { files } = await createBackup(db)
    await new Promise((r) => setTimeout(r, 5))
    await saveMemory(db, memoryInput({ title: '手元で直したタイトル' }), { id: ids.m3 })

    const parsed = await readBackupFiles(files)
    const local = await readLocalState(db)
    expect(planImport(local, parsed, 'merge', 'newer').next.memories.find((m) => m.id === ids.m3)!.title).toBe('手元で直したタイトル')
    expect(planImport(local, parsed, 'merge', 'local').next.memories.find((m) => m.id === ids.m3)!.title).toBe('手元で直したタイトル')
    expect(planImport(local, parsed, 'merge', 'backup').next.memories.find((m) => m.id === ids.m3)!.title).toBe('あの冬')
  })

  it('上書きすると、バックアップにない手元のデータは消え、写真ごと最近削除した記録に30日間残る', async () => {
    const source = freshDb()
    await seedArchive(source)
    const { files } = await createBackup(source)
    const target = freshDb()
    const own = await saveMemory(target, memoryInput({ title: '消える予定' }))
    await addPhoto(target, 'memory', own.id, fakeImage(50))
    await restoreInto(target, files, 'replace')
    expect((await target.memories.toArray()).map((m) => m.title).sort()).toEqual(['あの冬', '入学式', '夏の終わり'])
    const trash = await target.trash.toArray()
    expect(trash.map((e) => [e.title, e.origin, e.photoIds.length])).toEqual([['消える予定', 'restore', 1]])
    expect(await target.photoData.count()).toBe(3)
    // 戻せる
    expect(await restoreFromTrash(target, trash[0].id)).toEqual({ ok: true, key: `m:${own.id}` })
    expect((await target.memories.toArray()).map((m) => m.title).sort()).toEqual(['あの冬', '入学式', '夏の終わり', '消える予定'])
    expect(await target.photos.where('ownerId').equals(own.id).count()).toBe(1)
  })

  it('上書きしても、最近削除した記録が持つ写真のデータは消さない', async () => {
    const source = freshDb()
    await seedArchive(source)
    const { files } = await createBackup(source)
    const target = freshDb()
    const own = await saveMemory(target, memoryInput({ title: '先に消した記録' }))
    await addPhoto(target, 'memory', own.id, fakeImage(51))
    await deleteMemory(target, own.id)
    await restoreInto(target, files, 'replace')
    expect(await target.trash.count()).toBe(1)
    expect(await target.photoData.count()).toBe(3)
    await deleteTrashEntries(target)
    expect(await target.photoData.count()).toBe(2)
  })
})

describe('復元に失敗しても既存データは壊れない', () => {
  it('置き換えの途中で失敗すると、既存データはそのまま', async () => {
    const source = freshDb()
    await seedArchive(source)
    const { files } = await createBackup(source)

    const target = freshDb()
    await saveMemory(target, memoryInput({ title: '大切な記録' }))
    const before = await loadSnapshot(target)
    const parsed = await readBackupFiles(files)
    const plan = planImport(await readLocalState(target), parsed, 'replace')
    await expect(applyImport(target, plan, parsed, { failAfterPhotos: true })).rejects.toThrow()
    const after = await loadSnapshot(target)
    expect(stableStringify(after)).toBe(stableStringify(before))
    // 途中まで書き込まれた写真データは、次回起動時の点検で掃除される
    expect(await target.photoData.count()).toBe(2)
    await cleanupOrphans(target)
    expect(await target.photoData.count()).toBe(0)
  })
})

describe('想定外の内容を含む ZIP', () => {
  it('バックアップに含まれないファイルは展開せず無視する', async () => {
    const source = freshDb()
    await seedArchive(source)
    const { files } = await createBackup(source)
    const entries = unzipSync(new Uint8Array(await files[0].arrayBuffer()))
    entries['../../evil.sh'] = strToU8('rm -rf /')
    entries['photos/x/../../y.jpg'] = strToU8('x')
    const parsed = await readBackupFiles([new File([zipSync(entries) as Uint8Array<ArrayBuffer>], 'x.zip')])
    expect(parsed.data.memories).toHaveLength(3)
    expect(parsed.photoFiles.size).toBe(2)
  })
})

describe('分割ファイルの整合性', () => {
  it('分割数の情報が食い違うファイルは拒否する', async () => {
    const source = freshDb()
    const ids = await seedArchive(source)
    for (let i = 0; i < 3; i++) await addPhoto(source, 'memory', ids.m1, fakeImage(200 + i, 4000))
    const { files } = await createBackup(source, { partLimit: 9000 })
    expect(files.length).toBeGreaterThan(1)
    const entries = unzipSync(new Uint8Array(await files[1].arrayBuffer()))
    const manifest = JSON.parse(new TextDecoder().decode(entries['manifest.json']))
    manifest.partCount = files.length + 1
    entries['manifest.json'] = strToU8(JSON.stringify(manifest))
    const tampered = new File([zipSync(entries) as Uint8Array<ArrayBuffer>], files[1].name)
    await expect(readBackupFiles([files[0], tampered, ...files.slice(2)])).rejects.toThrow(/一致しません/)
  })
})

/** 書き出したバックアップの data.json を書き換える（旧バージョンや別の端末が書き出したものを再現する） */
async function rewriteBackup(files: File[], mutate: (data: Record<string, any>) => void): Promise<File[]> {
  const entries = unzipSync(new Uint8Array(await files[0].arrayBuffer()))
  const data = JSON.parse(new TextDecoder().decode(entries['data.json']))
  mutate(data)
  entries['data.json'] = strToU8(JSON.stringify(data))
  const manifest = JSON.parse(new TextDecoder().decode(entries['manifest.json']))
  const { sha256Hex } = await import('./format')
  manifest.files = await Promise.all(
    manifest.files.map(async (f: { path: string }) => ({ ...f, size: entries[f.path].byteLength, sha256: await sha256Hex(entries[f.path]) })),
  )
  entries['manifest.json'] = strToU8(JSON.stringify(manifest))
  return [new File([zipSync(entries) as Uint8Array<ArrayBuffer>], 'old.zip'), ...files.slice(1)]
}

describe('古い形式のバックアップ', () => {
  it('「当時の状況」を含むバックアップを復元すると、内容は文章へ移る', async () => {
    const source = freshDb()
    const ids = await seedArchive(source)
    const { files } = await createBackup(source)
    const old = await rewriteBackup(files, (data) => {
      for (const m of data.memories) m.situation = m.id === ids.m1 ? '受験の直前だった' : ''
    })
    const target = freshDb()
    await restoreInto(target, old, 'replace')
    const m1 = (await target.memories.get(ids.m1)) as unknown as Record<string, unknown>
    expect(m1.body).toBe('桜がきれいだった\n\n（当時の状況）\n受験の直前だった')
    expect('situation' in m1).toBe(false)
    const m2 = (await target.memories.get(ids.m2)) as unknown as Record<string, unknown>
    expect('situation' in m2).toBe(false)
  })

  it('「聴き始めた日」を含むバックアップ（0.5.0 より前）を復元すると、日付は思い出の文章へ移り、フォルダは空のまま', async () => {
    const source = freshDb()
    const ids = await seedArchive(source) // m1: [チェリー, 自作の歌]、m2: [チェリー]
    const { files } = await createBackup(source)
    const old = await rewriteBackup(files, (data) => {
      delete data.folders
      for (const l of data.memoryMusic) {
        l.listenedFrom = null
        if (l.memoryId === ids.m1 && l.musicId === ids.songA) l.listenedFrom = { start: { p: 'day', y: 2024, m: 4, d: 10 } }
        if (l.memoryId === ids.m1 && l.musicId === ids.songB) l.listenedFrom = { start: { p: 'month', y: 2024, m: 4 } }
      }
    })
    for (const mode of ['replace', 'merge'] as const) {
      const target = freshDb()
      await restoreInto(target, old, mode)
      expect((await target.memories.get(ids.m1))!.body).toBe(
        '桜がきれいだった\n\n（チェリーを聴き始めた日：2024年4月10日）\n（自作の歌を聴き始めた日：2024年4月）',
      )
      expect((await target.memories.get(ids.m2))!.body).toBe((await source.memories.get(ids.m2))!.body)
      for (const l of await target.memoryMusic.toArray()) expect('listenedFrom' in l).toBe(false)
      expect(await target.folders.count()).toBe(0)
    }
  })
})

describe('曲のフォルダのバックアップ', () => {
  it('フォルダは曲の順番ごとバックアップされ、上書き復元で元どおりになる。存在しない曲は外す', async () => {
    const source = freshDb()
    const ids = await seedArchive(source)
    const { createFolder } = await import('../db/repo')
    const folderId = await createFolder(source, 'よく聴く', [ids.songB, ids.songA])
    const { files } = await createBackup(source)
    const target = freshDb()
    await restoreInto(target, files, 'replace')
    expect(await target.folders.toArray()).toEqual(await source.folders.toArray())

    const tampered = await rewriteBackup(files, (data) => {
      data.folders[0].musicIds = [ids.songB, 'gone', ids.songB, ids.songA]
    })
    const target2 = freshDb()
    await restoreInto(target2, tampered, 'replace')
    expect((await target2.folders.get(folderId))!.musicIds).toEqual([ids.songB, ids.songA])
  })

  it('別の端末で同じプレイリストから作ったフォルダは、追加すると1つにまとまり、同じ曲は付け替わる', async () => {
    const { addMusicBulk } = await import('../db/repo')
    const song = (title: string, trackId: number) => ({
      title, artist: '歌手', album: '', source: 'itunes' as const, itunesTrackId: trackId, artworkUrl: null, trackViewUrl: null, releaseDate: null,
    })
    const playlist = { name: 'ドライブ', source: 'youtube' as const, sourceId: 'PL-drive' }
    const phoneA = freshDb()
    await addMusicBulk(phoneA, [song('A', 1), song('B', 2)], playlist)
    const { files } = await createBackup(phoneA)

    const phoneB = freshDb()
    const mine = await addMusicBulk(phoneB, [song('B', 2), song('C', 3)], playlist)
    const { plan } = await restoreInto(phoneB, files, 'merge')
    expect(plan.stats.added.folders).toBe(0)
    const folders = await phoneB.folders.toArray()
    expect(folders).toHaveLength(1)
    expect(folders[0].id).toBe(mine.folderId)
    const titles = await Promise.all(folders[0].musicIds.map(async (id) => (await phoneB.music.get(id))!.title))
    expect(titles).toEqual(['B', 'C', 'A'])
    expect(await phoneB.music.count()).toBe(3)
  })
})

describe('端末ごとの秘密の設定', () => {
  it('YouTube の API キーはバックアップに含めず、上書き復元しても手元の値が残る', async () => {
    const source = freshDb()
    await seedArchive(source)
    await source.settings.put({ key: 'youtubeApiKey', value: 'SECRET-KEY' })
    const { files } = await createBackup(source)
    const entries = unzipSync(new Uint8Array(await files[0].arrayBuffer()))
    expect(new TextDecoder().decode(entries['data.json'])).not.toContain('SECRET-KEY')

    const target = freshDb()
    await target.settings.put({ key: 'youtubeApiKey', value: 'MY-OWN-KEY' })
    await restoreInto(target, files, 'replace')
    expect((await target.settings.get('youtubeApiKey'))?.value).toBe('MY-OWN-KEY')
  })
})
