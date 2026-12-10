/**
 * 設定の「同期」：Google ドライブとつなぐ・合言葉・同期の状態・端末・合言葉の変更・やり直し・やめる。
 * 同期を使える版（Google の OAuth クライアントが設定された版）でだけ出す。
 */
import { useLiveQuery } from 'dexie-react-hooks'
import { type FormEvent, type ReactNode, type SyntheticEvent, useEffect, useState, useSyncExternalStore } from 'react'
import { db } from '../../db/db'
import { checkPassphrase, normalizePassphrase, PASSPHRASE_MIN_LENGTH } from '../../sync/crypto'
import type { SyncStatus } from '../../sync/engine'
import { deviceLabel } from '../../sync/format'
import type { LinkState } from '../../sync/link'
import { SYNC_AVAILABLE } from '../../sync/config'
import { linkFlow, syncEngine, syncScheduler } from '../../sync/runtime'
import { useFeedback } from '../components/Feedback'
import { Icon } from '../components/Icon'
import { describeSyncError, formatSyncTime, type SyncDevices, useSavedSyncStatus, useSyncDevices } from '../state/sync'
import f from '../styles/forms.module.css'
import s from './SettingsPage.module.css'

export function SyncSection() {
  return SYNC_AVAILABLE ? <SyncSettings /> : null
}

function SyncSettings() {
  // 読み込んでいる間は何も出さない（同期を使っている端末で、始める前の案内が一瞬出ないように）
  const status = useSavedSyncStatus()
  const link = useSyncExternalStore(linkFlow.subscribe, linkFlow.getState)

  // コードの入力を待っている間は、アプリに戻ったときに待たずに確かめる
  useEffect(() => {
    if (link.step !== 'code') return
    const check = () => {
      if (document.visibilityState === 'visible') linkFlow.checkNow()
    }
    document.addEventListener('visibilitychange', check)
    window.addEventListener('focus', check)
    return () => {
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('focus', check)
    }
  }, [link.step])

  const linking = link.step === 'starting' || link.step === 'code' || link.step === 'failed'
  return (
    <section className={s.section} id="sync">
      <h2 className={s.heading}>同期（ほかの端末と記録をそろえる）</h2>
      {linking ? <LinkSteps state={link} /> : status && <PhaseView status={status} justLinked={link.step === 'linked'} />}
    </section>
  )
}

function PhaseView({ status, justLinked }: { status: SyncStatus; justLinked: boolean }) {
  switch (status.phase) {
    case 'unavailable':
      return null
    case 'off':
      // つながった直後（状態の書き込みを待っている間）
      return justLinked ? <p className={s.meta}>準備しています…</p> : <SyncIntro />
    case 'relink':
      return <Relink />
    case 'needs-new-passphrase':
      return <CreatePassphrase status={status} />
    case 'needs-passphrase':
    case 'vault-changed':
      return <UnlockPassphrase status={status} />
    default:
      return <SyncOn status={status} />
  }
}

// ───────────────────────── 始める前 ─────────────────────────

function SyncIntro() {
  return (
    <>
      <p className={s.text}>
        PC と iPhone など、複数の端末の記録を自動でそろえます。記録は、あなたの Google ドライブの中の、このアプリ専用の見えない場所に、合言葉で暗号化して保存します（Google にも内容は読めません）。
      </p>
      <ul className={s.points}>
        <li>端末ごとに最初の1回だけ、Google にログインします（画面に出るコードを Google のページで入力します）。</li>
        <li>
          最初の同期では、それぞれの端末の記録を合わせます。ただし、すでに同期しているほかの端末で削除した記録は、この端末でも削除されます（30日間は戻せます）。
        </li>
        <li>同じ記録を2つの端末で変えたときは、あとから変えた方を使います。もう一方の内容は、その端末の「以前の内容」に30日間残ります。</li>
        <li>削除も同期します。削除した記録は、各端末の「最近削除した記録」に30日間残ります。</li>
        <li>下書きと設定（季節のテーマ、YouTube の API キーなど）は同期しません。</li>
      </ul>
      <p className={s.note}>写真が多いと、最初の同期に時間がかかります。始める前に、下の「バックアップ」で今の記録を保存しておくと安心です。</p>
      <button type="button" className={f.primary} onClick={() => void linkFlow.start()}>
        Google ドライブとつなぐ
      </button>
    </>
  )
}

// ───────────────────────── Google とつなぐ ─────────────────────────

/** 一定の間隔で描き直すための現在時刻 */
function useNow(interval: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), interval)
    return () => clearInterval(timer)
  }, [interval])
  return now
}

function LinkSteps({ state }: { state: LinkState }) {
  const { toast } = useFeedback()
  const now = useNow(15_000)
  if (state.step === 'starting') {
    return (
      <p className={s.meta} aria-live="polite">
        Google に接続しています…
      </p>
    )
  }
  if (state.step === 'failed') {
    return (
      <>
        <p className={s.error}>{state.message}</p>
        <div className={s.actions}>
          <button type="button" className={f.primary} onClick={() => void linkFlow.start()}>
            もう一度つなぐ
          </button>
          <button type="button" className={f.ghost} onClick={() => void linkFlow.cancel()}>
            やめる
          </button>
        </div>
      </>
    )
  }
  if (state.step !== 'code') return null
  const { authz } = state
  const minutes = Math.max(1, Math.ceil((authz.expiresAt - now) / 60_000))
  const host = authz.verificationUrl.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(authz.userCode)
      toast({ message: 'コードをコピーしました' })
    } catch {
      toast({ message: 'コピーできませんでした。コードを見ながら入力してください', tone: 'error' })
    }
  }
  return (
    <div className={s.result}>
      {/* 番号を CSS で描くので、Safari の読み上げでも一覧として伝わるよう role を付ける */}
      <ol className={s.steps} role="list">
        <li>
          <p>「Google のページを開く」を押し、次のコードを入力してください。</p>
          <p className={s.code}>
            <span className={s.codeText} aria-hidden="true">
              {authz.userCode}
            </span>
            {/* 読み上げでは1文字ずつ読む */}
            <span className={s.srOnly}>コード：{authz.userCode.split('').join(' ')}</span>
          </p>
          <div className={s.actions}>
            <a className={f.primary} href={authz.verificationUrl} target="_blank" rel="noopener noreferrer">
              Google のページを開く
              <Icon name="external" size={15} />
            </a>
            <button type="button" className={f.button} onClick={copy}>
              コードをコピー
            </button>
          </div>
          <p className={s.note}>ほかの端末やパソコンで {host} を開いて入力してもかまいません。</p>
        </li>
        <li>
          <p>Google アカウントを選び、内容を確かめて「続行」や「許可」を押してください。</p>
          <p className={s.note}>
            {/* Google の「ブランドの確認」を受けていない個人のアプリでは、名前の代わりにドメインが出ることがある */}
            Google の画面に、ご自身で登録したアプリの名前（Fondant Step）か、このアプリのアドレス（{location.hostname}）が出ていることを確かめてください。人から伝えられたコードは、決して入力しないでください。
          </p>
        </li>
        <li>
          <p>この画面に戻ると、次に進みます。</p>
        </li>
      </ol>
      <p className={s.meta} aria-live="polite">
        {state.offline ? 'インターネットにつながるのを待っています…' : `入力されるのを待っています…（コードの有効期限：あと${minutes}分）`}
      </p>
      <div>
        <button type="button" className={`${f.ghost} ${f.small}`} style={{ paddingLeft: 0 }} onClick={() => void linkFlow.cancel()}>
          やめる
        </button>
      </div>
    </div>
  )
}

function Relink() {
  return (
    <>
      <p className={s.warnText}>Google とのつながりが切れたため、同期を止めています。同期を続けるには、Google とつなぎ直してください。</p>
      <p className={s.note}>
        長いあいだ使わなかったときや、Google アカウントの設定でこのアプリへの許可を外したときなどに起こります。前と同じ Google アカウントでつなげば、合言葉の入力は要りません。
      </p>
      <button type="button" className={f.primary} onClick={() => void linkFlow.start()}>
        Google とつなぎ直す
      </button>
      <StopSync active={false} />
    </>
  )
}

// ───────────────────────── 合言葉 ─────────────────────────

function PassphraseInput({
  label,
  value,
  onChange,
  show,
  autoComplete,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  show: boolean
  autoComplete: 'new-password' | 'current-password'
}) {
  return (
    <label className={s.field}>
      <span className={f.label}>{label}</span>
      <input
        className={f.input}
        type={show ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete={autoComplete}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        maxLength={200}
      />
    </label>
  )
}

function ShowToggle({ show, onChange }: { show: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className={f.check}>
      <input type="checkbox" checked={show} onChange={(e) => onChange(e.target.checked)} />
      合言葉を表示する
    </label>
  )
}

const samePassphrase = (a: string, b: string) => normalizePassphrase(a) === normalizePassphrase(b)

function CreatePassphrase({ status }: { status: SyncStatus }) {
  const { toast } = useFeedback()
  const [pass, setPass] = useState('')
  const [again, setAgain] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const problem = checkPassphrase(pass)
    if (problem) return setError(`${problem}。`)
    if (!samePassphrase(pass, again)) return setError('確認のために入れた合言葉が一致しません。')
    setError(null)
    setBusy(true)
    try {
      const result = await syncEngine.createWithPassphrase(pass)
      if (result === 'exists') {
        toast({ message: 'ほかの端末で先に同期が始まっていました。その端末で決めた合言葉を入れてください', duration: 7000 })
        return
      }
      toast({ message: '同期を始めました' })
      void syncScheduler.syncNow()
    } catch (err) {
      setError(describeSyncError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {status.message && <p className={s.warnText}>{status.message}</p>}
      <p className={s.text}>
        {status.email ? `${status.email} とつながりました。` : 'Google とつながりました。'}
        次に、合言葉を決めてください。記録はこの合言葉で暗号化してから、ドライブに保存します。ほかの端末をつなぐときにも、この合言葉を入力します。
      </p>
      <div className={s.warnBox}>
        合言葉を忘れると、ドライブの同期データは誰にも読めなくなります（Google にもこのアプリにも戻せません）。紙に書くなどして保管してください。忘れたときは、どれかの端末に残っている記録から同期をやり直せます。
      </div>
      <form className={s.form} onSubmit={submit}>
        <PassphraseInput label={`合言葉（${PASSPHRASE_MIN_LENGTH}文字以上）`} value={pass} onChange={setPass} show={show} autoComplete="new-password" />
        <PassphraseInput label="合言葉（確認のため、もう一度）" value={again} onChange={setAgain} show={show} autoComplete="new-password" />
        <ShowToggle show={show} onChange={setShow} />
        <p className={f.hint}>ほかの端末でも入力するので、覚えやすく、人に推測されにくいものにしてください。ほかで使っているパスワードとは別のものにしてください。</p>
        {error && <p className={s.error}>{error}</p>}
        <div className={s.actions}>
          <button type="submit" className={f.primary} disabled={busy}>
            {busy ? '準備しています…' : '合言葉を決めて同期を始める'}
          </button>
        </div>
      </form>
      <StopSync active={false} />
    </>
  )
}

function UnlockPassphrase({ status }: { status: SyncStatus }) {
  const { toast } = useFeedback()
  const changed = status.phase === 'vault-changed'
  const [pass, setPass] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!pass.trim()) return setError('合言葉を入れてください。')
    setError(null)
    setBusy(true)
    try {
      const result = await syncEngine.unlockWithPassphrase(pass)
      if (result === 'wrong') {
        setError('合言葉が違います。同期を始めた端末で決めた合言葉を入れてください（大文字と小文字も区別します）。')
      } else if (result === 'missing') {
        toast({ message: 'ドライブに同期のデータが見つかりませんでした。合言葉を決めて始めてください', duration: 7000 })
      } else {
        toast({ message: changed ? '同期を再開しました' : '同期を始めました' })
        void syncScheduler.syncNow()
      }
    } catch (err) {
      setError(describeSyncError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {changed ? (
        <p className={s.warnText}>
          ほかの端末で同期がやり直されたため、同期を止めています。新しい合言葉を入れると、この端末の記録を合わせて同期を再開します。
        </p>
      ) : (
        <p className={s.text}>
          {status.email ? `${status.email} では` : 'この Google アカウントでは'}
          、ほかの端末で同期が始まっています。その端末で決めた合言葉を入れてください。この端末の記録と合わせます。
        </p>
      )}
      <form className={s.form} onSubmit={submit}>
        <PassphraseInput label={changed ? '新しい合言葉' : '合言葉'} value={pass} onChange={setPass} show={show} autoComplete="current-password" />
        <ShowToggle show={show} onChange={setShow} />
        {error && <p className={s.error}>{error}</p>}
        <div className={s.actions}>
          <button type="submit" className={f.primary} disabled={busy}>
            {busy ? '確かめています…' : changed ? '同期を再開する' : '同期を始める'}
          </button>
        </div>
      </form>
      <details className={s.details}>
        <summary>合言葉を忘れたとき</summary>
        <ResetForm />
      </details>
      <StopSync active={false} />
    </>
  )
}

function ChangePassphraseForm({ onDone }: { onDone: () => void }) {
  const { toast } = useFeedback()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!current.trim()) return setError('今の合言葉を入れてください。')
    const problem = checkPassphrase(next)
    if (problem) return setError(`${problem}。`)
    if (!samePassphrase(next, again)) return setError('確認のために入れた新しい合言葉が一致しません。')
    if (samePassphrase(next, current)) return setError('新しい合言葉が、今の合言葉と同じです。')
    setError(null)
    setBusy(true)
    try {
      const result = await syncEngine.changePassphrase(current, next)
      if (result === 'wrong') {
        setError('今の合言葉が違います。')
        return
      }
      toast({ message: '合言葉を変えました。ほかの端末は、そのまま同期を続けられます', duration: 6000 })
      onDone()
    } catch (err) {
      setError(describeSyncError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className={s.form} onSubmit={submit}>
      <p className={s.text}>ほかの端末は、そのまま同期を続けられます。これから新しくつなぐ端末では、新しい合言葉を入れてください。</p>
      <PassphraseInput label="今の合言葉" value={current} onChange={setCurrent} show={show} autoComplete="current-password" />
      <PassphraseInput label={`新しい合言葉（${PASSPHRASE_MIN_LENGTH}文字以上）`} value={next} onChange={setNext} show={show} autoComplete="new-password" />
      <PassphraseInput label="新しい合言葉（確認のため、もう一度）" value={again} onChange={setAgain} show={show} autoComplete="new-password" />
      <ShowToggle show={show} onChange={setShow} />
      {error && <p className={s.error}>{error}</p>}
      <div className={s.actions}>
        <button type="submit" className={f.primary} disabled={busy}>
          {busy ? '変えています…' : '合言葉を変える'}
        </button>
      </div>
    </form>
  )
}

/** 同期をやり直す（合言葉を忘れたときなど） */
function ResetForm() {
  const { toast, confirm } = useFeedback()
  const [pass, setPass] = useState('')
  const [again, setAgain] = useState('')
  const [show, setShow] = useState(false)
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const problem = checkPassphrase(pass)
    if (problem) return setError(`${problem}。`)
    if (!samePassphrase(pass, again)) return setError('確認のために入れた合言葉が一致しません。')
    const ok = await confirm({
      title: '同期をやり直しますか？',
      message: (
        <>
          <p>ドライブにある同期のデータ（すべての端末のもの）を削除し、新しい合言葉で、この端末の記録から作り直します。</p>
          <p>ほかの端末は、新しい合言葉を入れるまで同期が止まります。各端末の記録はそのまま残ります。</p>
        </>
      ),
      confirmLabel: 'やり直す',
      danger: true,
    })
    if (!ok) return
    setError(null)
    setBusy('やり直しています…')
    try {
      await syncScheduler.runExclusive(
        () => syncEngine.resetWithPassphrase(pass),
        () => setBusy('ほかの画面で同期しています。終わるのを待っています…'),
      )
      toast({ message: '同期をやり直しました。ほかの端末では、新しい合言葉を入れてください', duration: 7000 })
      void syncScheduler.syncNow()
    } catch (err) {
      setError(describeSyncError(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <form className={s.form} onSubmit={submit}>
      <p className={s.text}>
        ドライブの同期データを削除し、新しい合言葉で、この端末の記録から作り直します。ほかの端末では、新しい合言葉を入れると同期を再開できます（各端末の記録はそのまま残り、互いに合わせます）。
      </p>
      <PassphraseInput label={`新しい合言葉（${PASSPHRASE_MIN_LENGTH}文字以上）`} value={pass} onChange={setPass} show={show} autoComplete="new-password" />
      <PassphraseInput label="新しい合言葉（確認のため、もう一度）" value={again} onChange={setAgain} show={show} autoComplete="new-password" />
      <ShowToggle show={show} onChange={setShow} />
      <label className={f.check} style={{ alignItems: 'flex-start' }}>
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
        <span>ドライブの同期データを削除して作り直すことを理解しました</span>
      </label>
      {error && <p className={s.error}>{error}</p>}
      <div className={s.actions}>
        <button type="submit" className={f.danger} disabled={!agreed || busy !== null}>
          {busy ?? '同期をやり直す'}
        </button>
      </div>
    </form>
  )
}

// ───────────────────────── 同期を使っているとき ─────────────────────────

function headline(status: SyncStatus): { title: string; detail: ReactNode; warn: boolean } {
  switch (status.phase) {
    case 'syncing':
      return {
        title: '同期しています…',
        detail: status.lastSyncAt
          ? `前回の同期：${formatSyncTime(status.lastSyncAt)}`
          : '最初の同期です。写真が多いと時間がかかります（途中で閉じても、次に開いたときに続きから行います）。',
        warn: false,
      }
    case 'offline':
      return { title: 'オフラインです', detail: 'インターネットにつながると同期します。', warn: false }
    case 'error':
      return { title: '同期できませんでした', detail: `${status.message ?? ''} しばらくすると、もう一度試します。`, warn: true }
    case 'update-required':
      return { title: 'アプリの更新が必要です', detail: status.message, warn: true }
    default:
      return { title: '同期しています', detail: `最後の同期：${formatSyncTime(status.lastSyncAt)}`, warn: false }
  }
}

function SyncOn({ status }: { status: SyncStatus }) {
  const devices = useSyncDevices()
  const historyCount = useLiveQuery(() => db.history.count(), [])
  const [open, setOpen] = useState<'change' | 'reset' | null>(null)
  const head = headline(status)
  const toggle = (panel: 'change' | 'reset') => (e: SyntheticEvent<HTMLDetailsElement>) => {
    const isOpen = e.currentTarget.open
    setOpen((cur) => (isOpen ? panel : cur === panel ? null : cur))
  }
  return (
    <>
      <div className={s.syncState} data-warn={head.warn || undefined}>
        <Icon name="cloud" size={22} />
        <div>
          <p className={s.syncHead}>{head.title}</p>
          {head.detail && <p className={s.meta}>{head.detail}</p>}
        </div>
      </div>
      {status.progress && (
        <div className={s.progress}>
          <progress max={Math.max(1, status.progress.total)} value={status.progress.done} />
          <span className={s.meta}>
            {status.progress.label}（{status.progress.done}/{status.progress.total}）
          </span>
        </div>
      )}
      {status.phase === 'idle' && status.message && <p className={s.note}>{status.message}</p>}
      {status.phase === 'update-required' && (
        <p className={s.note}>
          アプリを開き直すと、更新の案内（「新しいバージョンがあります」）が表示されます。「更新する」を押してください。
        </p>
      )}
      <div className={s.actions}>
        <button type="button" className={f.button} disabled={status.phase === 'syncing'} onClick={() => void syncScheduler.syncNow()}>
          今すぐ同期
        </button>
        {status.phase === 'update-required' && (
          <button type="button" className={f.ghost} onClick={() => location.reload()}>
            アプリを読み込み直す
          </button>
        )}
      </div>
      <p className={s.meta}>Google アカウント：{status.email ?? '（表示できません）'}</p>
      <DeviceList devices={devices} />
      {!!historyCount && (
        <p className={s.note}>
          ほかの端末の変更と重なったときの内容などが、「以前の内容」に{historyCount}件あります。
          <button type="button" className={s.linkButton} onClick={() => document.getElementById('history')?.scrollIntoView({ block: 'start' })}>
            見る
          </button>
        </p>
      )}
      <details className={s.details} open={open === 'change'} onToggle={toggle('change')}>
        <summary>合言葉を変える</summary>
        {open === 'change' && <ChangePassphraseForm onDone={() => setOpen(null)} />}
      </details>
      <details className={s.details} open={open === 'reset'} onToggle={toggle('reset')}>
        <summary>同期をやり直す（合言葉を忘れたときなど）</summary>
        {open === 'reset' && <ResetForm />}
      </details>
      <StopSync active />
    </>
  )
}

function DeviceList({ devices }: { devices: SyncDevices | undefined }) {
  if (!devices) return null
  const others = Object.entries(devices.remote).sort(([, a], [, b]) => (a.savedAt < b.savedAt ? 1 : a.savedAt > b.savedAt ? -1 : 0))
  return (
    <div className={s.devices}>
      <p className={s.resultTitle}>同期している端末</p>
      <ul>
        <li>
          <span className={s.deviceName}>この端末（{deviceLabel()}）</span>
          <span className={s.meta}>最後に記録を送った日時：{formatSyncTime(devices.pushedAt)}</span>
        </li>
        {others.map(([id, d]) => (
          <li key={id}>
            <span className={s.deviceName}>{d.label || '名前のわからない端末'}</span>
            <span className={s.meta}>最後に記録を送った日時：{formatSyncTime(d.savedAt || null)}</span>
            {d.newer && <span className={s.warnText}>新しい版のアプリを使っています。この端末のアプリを更新してください。</span>}
            {d.unreadable && !d.newer && (
              <span className={s.warnText}>
                この端末のデータを読めませんでした（同期をやり直す前のデータかもしれません。その端末で新しい合言葉を入れると直ります）。
              </span>
            )}
            {d.skipped > 0 && <span className={s.note}>読めなかった記録が{d.skipped}件あります（新しい版のアプリで作られた可能性があります）。</span>}
          </li>
        ))}
        {others.length === 0 && (
          <li className={s.note}>ほかの端末はまだありません。ほかの端末でも、設定の「同期」から同じ Google アカウントでつないでください。</li>
        )}
      </ul>
    </div>
  )
}

/** この端末の同期をやめる（つないだだけで合言葉を入れていなければ、つながりを解除する） */
function StopSync({ active }: { active: boolean }) {
  const { toast, confirm } = useFeedback()
  const [busy, setBusy] = useState<string | null>(null)
  const stop = async () => {
    const ok = await confirm(
      active
        ? {
            title: 'この端末の同期をやめますか？',
            message: (
              <>
                <p>この端末の記録はそのまま残ります。ほかの端末との同期が止まり、ドライブにあるこの端末の同期ファイルを削除します（ほかの端末の記録は変わりません）。</p>
                <p>もう一度同期するときは、Google へのログインと合言葉の入力が必要です。</p>
              </>
            ),
            confirmLabel: '同期をやめる',
            danger: true,
          }
        : {
            title: 'Google とのつながりを解除しますか？',
            message: 'この端末の記録はそのまま残ります。',
            confirmLabel: '解除する',
          },
    )
    if (!ok) return
    setBusy('処理しています…')
    try {
      await syncScheduler.runExclusive(
        () => syncEngine.disconnect(),
        () => setBusy('ほかの画面で同期しています。終わるのを待っています…'),
      )
      await linkFlow.cancel()
      toast({ message: active ? 'この端末の同期をやめました' : 'Google とのつながりを解除しました' })
    } catch (err) {
      toast({ message: describeSyncError(err), tone: 'error' })
    } finally {
      setBusy(null)
    }
  }
  return (
    <div>
      <button type="button" className={`${f.ghost} ${f.small} ${s.dangerLink}`} onClick={stop} disabled={busy !== null}>
        {busy ?? (active ? 'この端末の同期をやめる' : 'やめる（Google とのつながりを解除する）')}
      </button>
    </div>
  )
}
