import { describe, expect, it } from 'vitest'
import { isRoughReleaseDate, releaseDatePoint, releaseDay } from './releaseDate'
import { baseTitle, cleanChannel, cleanTitle, isLatinOnly, isVariant, parseSongList, parseYouTubeVideo, pickBest, sameArtistName } from './songImport'

describe('曲名の一覧の解析', () => {
  it('「曲名 / アーティスト」など様々な区切りを読み取り、番号・再生時間・空行を無視する', () => {
    const text = [
      '1. チェリー / スピッツ',
      '2) 夜に駆ける - YOASOBI  4:21',
      '',
      '・高嶺の花子さん／back number',
      'Lemon\t米津玄師',
      '曲名だけ',
    ].join('\n')
    expect(parseSongList(text).map((e) => [e.title, e.artist])).toEqual([
      ['チェリー', 'スピッツ'],
      ['夜に駆ける', 'YOASOBI'],
      ['高嶺の花子さん', 'back number'],
      ['Lemon', '米津玄師'],
      ['曲名だけ', ''],
    ])
  })

  it('「アーティスト / 曲名」の順も指定でき、同じ曲は1つにまとめる', () => {
    const entries = parseSongList('スピッツ / チェリー\nスピッツ / チェリー\nｽﾋﾟｯﾂ / チェリー', 'artist-title')
    expect(entries.map((e) => [e.title, e.artist])).toEqual([['チェリー', 'スピッツ']])
  })
})

describe('YouTube の動画タイトルの解析', () => {
  it('「- Topic」チャンネルはタイトルが曲名', () => {
    expect(parseYouTubeVideo('チェリー', 'スピッツ - Topic')).toEqual({ title: 'チェリー', artist: 'スピッツ' })
  })
  it('「アーティスト - 曲名 (Official Video)」「アーティスト『曲名』MV」などを分解する', () => {
    expect(parseYouTubeVideo('back number - 高嶺の花子さん (Official Music Video)', 'back number')).toEqual({
      title: '高嶺の花子さん',
      artist: 'back number',
    })
    expect(parseYouTubeVideo('YOASOBI「夜に駆ける」 Official Music Video', 'Ayase / YOASOBI')).toEqual({
      title: '夜に駆ける',
      artist: 'YOASOBI',
    })
    expect(parseYouTubeVideo('米津玄師 MV「Lemon」', '米津玄師')).toEqual({ title: 'Lemon', artist: '米津玄師' })
    expect(parseYouTubeVideo('マリーゴールド【MV】', 'あいみょん Official Channel')).toEqual({ title: 'マリーゴールド', artist: 'あいみょん' })
  })
  it('チャンネル名と一致する側をアーティストとみなす（「【MV】曲名 / アーティスト」など）', () => {
    expect(parseYouTubeVideo('【MV】マリーゴールド / あいみょん', 'あいみょん')).toEqual({ title: 'マリーゴールド', artist: 'あいみょん' })
    expect(parseYouTubeVideo('あいみょん / マリーゴールド', 'あいみょん')).toEqual({ title: 'マリーゴールド', artist: 'あいみょん' })
    expect(parseYouTubeVideo('【Ado】うっせぇわ', 'Ado')).toEqual({ title: 'うっせぇわ', artist: 'Ado' })
  })
  it('チャンネル名で決められなければ「曲名 / アーティスト」「アーティスト - 曲名」の慣習に従う', () => {
    expect(parseYouTubeVideo('マリーゴールド / あいみょん', 'cover channel')).toEqual({ title: 'マリーゴールド', artist: 'あいみょん' })
    expect(parseYouTubeVideo('Vaundy：怪獣の花唄 MUSIC VIDEO', 'Vaundy')).toEqual({ title: '怪獣の花唄', artist: 'Vaundy' })
    expect(parseYouTubeVideo('King Gnu - 白日', 'someone')).toEqual({ title: '白日', artist: 'King Gnu' })
  })
  it('3つ目以降の区切り（「/ THE FIRST TAKE」など）は使わない。空白のない「/」は曲名の一部', () => {
    expect(parseYouTubeVideo('LiSA - 紅蓮華 / THE FIRST TAKE', 'THE FIRST TAKE')).toEqual({ title: '紅蓮華', artist: 'LiSA' })
    expect(parseYouTubeVideo('Tani Yuuki - W/X/Y (Official Video)', 'Tani Yuuki')).toEqual({ title: 'W/X/Y', artist: 'Tani Yuuki' })
  })
  it('削除・非公開の動画は除く', () => {
    expect(parseYouTubeVideo('Deleted video', '')).toBeNull()
    expect(parseYouTubeVideo('Private video', '')).toBeNull()
  })
  it('飾りの除去', () => {
    expect(cleanTitle('Pretender [Official Video]')).toBe('Pretender')
    expect(cleanTitle('白日 (Lyric Video)')).toBe('白日')
    expect(cleanChannel('King Gnu Official YouTube Channel')).toBe('King Gnu')
  })
})

describe('iTunes の候補との照合', () => {
  const cands = [
    { title: 'チェリー', artist: '愛内里菜', id: 1 },
    { title: 'チェリー', artist: 'スピッツ', id: 2 },
    { title: 'チェリーボーイ', artist: '誰か', id: 3 },
  ]
  it('曲名とアーティストが合う候補を選ぶ', () => {
    expect(pickBest({ title: 'チェリー', artist: 'スピッツ' }, cands)).toMatchObject({ best: { id: 2 }, quality: 'good' })
  })
  it('アーティストが合わなければ「要確認」、曲名が合わなければ候補なし', () => {
    expect(pickBest({ title: 'チェリー', artist: '別の人' }, cands).quality).toBe('uncertain')
    expect(pickBest({ title: 'まったく別の曲', artist: 'スピッツ' }, cands)).toEqual({ best: null, quality: 'none', swapped: false })
  })

  // 以下は iTunes の実際の検索結果（2026年12月）をもとにした例
  it('ライブ・オルゴール・カラオケなどの別の版より、元の曲を選ぶ', () => {
    const results = [
      { title: '高嶺の花子さん (Live at NISSAN STADIUM, 2026)', artist: 'back number', releaseDate: '2026-10-03T12:00:00Z', id: 'live' },
      { title: '高嶺の花子さん', artist: 'back number', releaseDate: '2013-06-26T12:00:00Z', id: 'studio' },
      { title: '高嶺の花子さん/back number(オルゴール)', artist: 'RELAX MUSIC BOX', releaseDate: '2025-01-31T12:00:00Z', id: 'box' },
    ]
    expect(pickBest({ title: '高嶺の花子さん', artist: 'back number' }, results)).toMatchObject({ best: { id: 'studio' }, quality: 'good' })
    // 別の版しかなければ「要確認」
    expect(pickBest({ title: '高嶺の花子さん', artist: 'back number' }, [results[0]])).toMatchObject({ best: { id: 'live' }, quality: 'uncertain' })
    // 元の曲名・動画タイトルに「Live」とあれば、ライブ版も同じ扱い（同点なら早いリリース）
    expect(pickBest({ title: '高嶺の花子さん', artist: 'back number', source: '高嶺の花子さん (Live)' }, results).best?.id).toBe('studio')
  })
  it('同じ曲が複数の作品に入っていれば、最も早いリリースを選ぶ（年だけの仮の日付「1月1日」は同じ年の中で後回し）', () => {
    const hanamizuki = [
      { title: 'ハナミズキ', artist: '一青窈', releaseDate: '2015-07-01T07:00:00Z', id: 'single2015' },
      { title: 'ハナミズキ', artist: '一青窈', releaseDate: '2004-02-11T08:00:00Z', id: 'album2004' },
      { title: 'ハナミズキ', artist: '一青窈', releaseDate: '2015-07-22T07:00:00Z', id: 'best2015' },
    ]
    expect(pickBest({ title: 'ハナミズキ', artist: '一青窈' }, hanamizuki).best?.id).toBe('album2004')
    const cherry = [
      { title: 'チェリー', artist: 'スピッツ', releaseDate: '1996-04-10T07:00:00Z', id: 'indigo' },
      { title: 'チェリー', artist: 'スピッツ', releaseDate: '1996-01-01T08:00:00Z', id: 'cyclehit' },
    ]
    expect(pickBest({ title: 'チェリー', artist: 'スピッツ' }, cherry).best?.id).toBe('indigo')
    // 年が違えば、仮の日付でも早い年を選ぶ
    expect(pickBest({ title: 'チェリー', artist: 'スピッツ' }, [cherry[0], { ...cherry[1], releaseDate: '1995-01-01T08:00:00Z' }]).best?.id).toBe('cyclehit')
  })
  it('括弧も含めて曲名が一致する元の曲を、「(feat. …)」「(2022 Mix)」などより優先する。同じ日のリリースは検索順', () => {
    const firstLove = [
      { title: 'First Love', artist: '宇多田ヒカル', releaseDate: '1999-01-01T12:00:00Z', id: 'ep' },
      { title: 'First Love (2022 Mix)', artist: '宇多田ヒカル', releaseDate: '2022-12-09T12:00:00Z', id: 'mix' },
      { title: 'First Love (feat. デヴィッド・サンボーン)', artist: '宇多田ヒカル', releaseDate: '1999-04-28T12:00:00Z', id: 'feat' },
      { title: 'First Love - From THE FIRST TAKE', artist: '宇多田ヒカル', releaseDate: '2025-06-09T12:00:00Z', id: 'take' },
    ]
    expect(pickBest({ title: 'First Love', artist: '宇多田ヒカル' }, firstLove)).toMatchObject({ best: { id: 'ep' }, quality: 'good' })
    expect(isVariant('First Love (2022 Mix)', 'First Love')).toBe(true)
    expect(isVariant('First Love - From THE FIRST TAKE', 'First Love')).toBe(true)
    const yoru = [
      { title: '夜に駆ける', artist: 'YOASOBI', releaseDate: '2019-12-15T12:00:00Z', id: 'single' },
      { title: '夜に駆ける', artist: 'YOASOBI', releaseDate: '2019-12-15T08:00:00Z', id: 'album' },
    ]
    expect(pickBest({ title: '夜に駆ける', artist: 'YOASOBI' }, yoru).best?.id).toBe('single')
  })
  it('曲名とアーティストが逆に読み取られていても、両方が合えば見つける', () => {
    const results = [{ title: 'マリーゴールド', artist: 'あいみょん', id: 1 }]
    expect(pickBest({ title: 'あいみょん', artist: 'マリーゴールド' }, results)).toMatchObject({ best: { id: 1 }, quality: 'good', swapped: true })
    expect(pickBest({ title: 'マリーゴールド', artist: 'あいみょん' }, results)).toMatchObject({ swapped: false })
    // アーティストが合わなければ、逆向きでは選ばない
    expect(pickBest({ title: '別の人', artist: 'マリーゴールド' }, results).best).toBeNull()
  })
  it('別の版の判定', () => {
    expect(isVariant('マリーゴールド (Instrumental)', 'マリーゴールド')).toBe(true)
    expect(isVariant('チェリー (Piano Version)', 'チェリー')).toBe(true)
    expect(isVariant('高嶺の花子さん [カラオケ] [オリジナルアーティスト:back number]', '高嶺の花子さん')).toBe(true)
    expect(isVariant('Hey Jude - Remastered 2015', 'Hey Jude')).toBe(true)
    // 曲名そのものに含まれる語は別の版ではない
    expect(isVariant('Live Forever', 'Live Forever')).toBe(false)
    expect(isVariant('ピアノ・レッスン', 'ピアノ・レッスン')).toBe(false)
    expect(isVariant('チェリー (Acoustic)', 'チェリー (Acoustic)')).toBe(false)
  })
})

describe('リリース日', () => {
  it('iTunes の日時は日本時間の日付にする', () => {
    expect(releaseDatePoint('2013-06-26T12:00:00Z')).toEqual({ p: 'day', y: 2013, m: 6, d: 26 })
    // UTC で前日 15時以降 = 日本時間では翌日
    expect(releaseDatePoint('2019-12-14T15:00:00Z')).toEqual({ p: 'day', y: 2019, m: 12, d: 15 })
  })
  it('iTunes の「1月1日」は年しかわからない仮の日付とみなし、年の精度で入れる（手入力の1月1日はそのまま）', () => {
    expect(releaseDatePoint('1999-01-01T12:00:00Z')).toEqual({ p: 'year', y: 1999 })
    expect(releaseDatePoint('1995-12-31T15:00:00Z')).toEqual({ p: 'year', y: 1996 })
    expect(isRoughReleaseDate('1999-01-01T12:00:00Z')).toBe(true)
    expect(releaseDatePoint('2010-01-01')).toEqual({ p: 'day', y: 2010, m: 1, d: 1 })
    expect(isRoughReleaseDate('2010-01-01')).toBe(false)
    expect(releaseDay('1999-01-01T12:00:00Z')).toEqual({ y: 1999, m: 1, d: 1 })
  })
  it('手入力の YYYY-MM-DD はそのまま、不正な値は null', () => {
    expect(releaseDatePoint('1996-04-10')).toEqual({ p: 'day', y: 1996, m: 4, d: 10 })
    expect(releaseDatePoint('')).toBeNull()
    expect(releaseDatePoint('not a date')).toBeNull()
  })
})

describe('英語・ローマ字表記', () => {
  it('アーティスト名の比較（大文字小文字・語順の違いは同じ、別人は違う）', () => {
    expect(sameArtistName('Aimyon', 'aimyon')).toBe(true)
    expect(sameArtistName('Official HIGE DANdism', 'OFFICIAL HIGE DANDISM')).toBe(true)
    expect(sameArtistName('Hitoto Yo', 'Yo Hitoto')).toBe(true)
    expect(sameArtistName('Kenshi Yonezu 米津玄師', 'Kenshi Yonezu')).toBe(true)
    expect(sameArtistName('Aimyon', 'Kazutoshi Sakurai')).toBe(false)
    expect(sameArtistName('', 'aimyon')).toBe(false)
  })
  it('飾りを除いた曲名', () => {
    expect(baseTitle('怪獣の花唄 - replica -')).toBe('怪獣の花唄')
    expect(baseTitle('白日 (King Gnu Dome Tour THE GREATEST UNKNOWN at TOKYO DOME)')).toBe('白日')
    expect(baseTitle('First Love - From THE FIRST TAKE')).toBe('First Love')
    expect(baseTitle('マリーゴールド')).toBe('マリーゴールド')
    expect(baseTitle('(タイトルが括弧だけ)')).toBe('(タイトルが括弧だけ)')
  })
  it('英語・ローマ字だけの曲名か', () => {
    expect(isLatinOnly('Yoru ni Kakeru')).toBe(true)
    expect(isLatinOnly('Lemon')).toBe(true)
    expect(isLatinOnly('夜に駆ける')).toBe(false)
    expect(isLatinOnly('Pretender (ﾌﾟﾘﾃﾝﾀﾞｰ)')).toBe(false)
    expect(isLatinOnly('1234')).toBe(false)
  })
  it('iTunes で確かめられた手がかりがあれば、文字が違っても一致とみなす', () => {
    const c = [{ trackId: 1, artistId: 10, title: 'マリーゴールド', artist: 'あいみょん' }]
    expect(pickBest({ title: 'Marigold', artist: 'Aimyon' }, c).quality).toBe('none')
    expect(pickBest({ title: 'Marigold', artist: 'Aimyon' }, c, { artistIds: new Set([10]), titleTrackIds: new Set([1]) })).toMatchObject({
      best: { trackId: 1 },
      quality: 'good',
    })
    // アーティストだけ確かめられた場合、曲名が合わなければ選ばない
    expect(pickBest({ title: 'Marigold', artist: 'Aimyon' }, c, { artistIds: new Set([10]) }).best).toBeNull()
  })
})
