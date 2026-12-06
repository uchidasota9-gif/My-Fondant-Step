/** YouTube Data API キーの設定（曲の一斉登録用。端末内にだけ保存し、バックアップには含めない） */
import { useState } from 'react'
import { db } from '../../db/db'
import { setSetting } from '../../db/repo'
import { useSettings } from '../state/settings'
import f from '../styles/forms.module.css'
import { useFeedback } from './Feedback'

export function YouTubeKeyGuide() {
  const site = typeof location !== 'undefined' ? `${location.origin}${location.pathname.replace(/[^/]*$/, '')}*` : ''
  return (
    <details style={{ fontSize: 13, lineHeight: 1.8, color: 'var(--ink-soft)' }}>
      <summary style={{ cursor: 'pointer', color: 'var(--accent)', minHeight: 32 }}>API キーの取得方法（無料・最初に一度だけ）</summary>
      <ol style={{ paddingLeft: '1.3em', margin: '8px 0' }}>
        <li>
          パソコンかスマートフォンで <strong>Google Cloud コンソール</strong>（console.cloud.google.com）を開き、Google アカウントでログインする
        </li>
        <li>画面上部の「プロジェクトを選択」→「新しいプロジェクト」で、任意の名前（例：fondant-step）のプロジェクトを作る</li>
        <li>「API とサービス」→「ライブラリ」で「YouTube Data API v3」を検索し、「有効にする」を押す</li>
        <li>「API とサービス」→「認証情報」→「認証情報を作成」→「API キー」を押し、表示されたキーをコピーする</li>
        <li>
          （おすすめ）作成したキーを開き、「アプリケーションの制限」を「ウェブサイト」にして <code style={{ wordBreak: 'break-all' }}>{site}</code>{' '}
          を追加、「API の制限」で「YouTube Data API v3」だけを選んで保存する（他のサイトで悪用されるのを防げます）
        </li>
        <li>コピーしたキーを下の欄に貼り付けて保存する</li>
      </ol>
      <p>
        料金はかかりません（読み込みは50曲ごとに1回分。無料枠は1日10,000回分）。読み込めるのは「公開」か「限定公開」のプレイリストです。YouTube Music
        で作ったプレイリストは、プレイリストの編集画面で公開範囲を「限定公開」にしてください。
      </p>
    </details>
  )
}

export function YouTubeKeyEditor() {
  const settings = useSettings()
  const { toast, confirm } = useFeedback()
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  if (!settings) return null
  const key = settings.youtubeApiKey
  const save = async () => {
    const v = value.trim()
    if (!/^[\w-]{20,100}$/.test(v)) {
      toast({ message: 'API キーの形式が正しくありません。コピーしたキーをそのまま貼り付けてください', tone: 'error' })
      return
    }
    await setSetting(db, 'youtubeApiKey', v)
    setValue('')
    setEditing(false)
    toast({ message: 'API キーを保存しました（この端末にだけ保存されます）' })
  }
  if (key && !editing) {
    return (
      <div className={f.row} style={{ alignItems: 'center' }}>
        <span style={{ fontSize: 13, color: 'var(--ink-soft)' }}>
          API キー：設定済み（…{key.slice(-4)}）
        </span>
        <button type="button" className={`${f.ghost} ${f.small}`} style={{ flex: 'none' }} onClick={() => setEditing(true)}>
          変更
        </button>
        <button
          type="button"
          className={`${f.ghost} ${f.small}`}
          style={{ flex: 'none' }}
          onClick={async () => {
            const ok = await confirm({ title: 'API キーを削除しますか？', message: 'プレイリストの URL からの一斉登録が使えなくなります。', confirmLabel: '削除する', danger: true })
            if (ok) await setSetting(db, 'youtubeApiKey', null)
          }}
        >
          削除
        </button>
      </div>
    )
  }
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <YouTubeKeyGuide />
      <div className={f.row}>
        <input
          className={f.input}
          type="password"
          autoComplete="off"
          aria-label="YouTube Data API キー"
          placeholder="API キーを貼り付け"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <button type="button" className={`${f.button} ${f.small}`} style={{ flex: 'none' }} onClick={save} disabled={!value.trim()}>
          保存
        </button>
      </div>
      <p className={f.hint}>キーはこの端末の中にだけ保存され、バックアップファイルには含まれません。</p>
    </div>
  )
}
