/** 思い出・グループを選ぶシート */
import { useMemo, useState } from 'react'
import { buildSearchIndex, matchesQuery, tokenize } from '../../domain/search'
import type { Id } from '../../domain/types'
import f from '../styles/forms.module.css'
import { useArchive } from '../state/archive'
import { MemoryListItem } from './MemoryListItem'
import { Sheet } from './Sheet'

export function MemoryPicker({
  open,
  onClose,
  title,
  onPick,
  multiple = false,
  excludeIds = [],
  confirmLabel = '追加',
}: {
  open: boolean
  onClose: () => void
  title: string
  onPick: (ids: Id[]) => void
  multiple?: boolean
  excludeIds?: Id[]
  confirmLabel?: string
}) {
  const archive = useArchive()
  const [q, setQ] = useState('')
  const [selected, setSelected] = useState<Id[]>([])
  const index = useMemo(() => (archive ? buildSearchIndex(archive.snapshot) : null), [archive])
  if (!archive || !index) return null
  const tokens = tokenize(q)
  const list = archive.layout.order
    .filter((id) => !tokens.length || matchesQuery(index.memoryText.get(id) ?? '', tokens))
    .map((id) => archive.memoryById.get(id)!)
  const close = () => {
    setSelected([])
    setQ('')
    onClose()
  }
  return (
    <Sheet
      open={open}
      onClose={close}
      title={title}
      tall
      footer={
        multiple ? (
          <button
            type="button"
            className={f.primary}
            disabled={!selected.length}
            onClick={() => {
              onPick(selected)
              close()
            }}
          >
            {selected.length ? `${selected.length}件を${confirmLabel}` : confirmLabel}
          </button>
        ) : undefined
      }
    >
      <input
        className={f.input}
        type="search"
        placeholder="タイトル・曲名・場所などで絞り込む"
        aria-label="思い出を絞り込む"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {list.length === 0 ? (
        <p style={{ padding: '16px 2px', color: 'var(--graphite)', fontSize: 14 }}>該当する思い出がありません。</p>
      ) : (
        <ul style={{ padding: 0, margin: '8px 0 0' }}>
          {list.map((m) => {
            const excluded = excludeIds.includes(m.id)
            return (
              <MemoryListItem
                key={m.id}
                memory={m}
                disabled={excluded}
                selected={selected.includes(m.id)}
                extra={excluded ? <span style={{ fontSize: 11, color: 'var(--pencil)' }}>選べません</span> : undefined}
                onSelect={() => {
                  if (excluded) return
                  if (!multiple) {
                    onPick([m.id])
                    close()
                    return
                  }
                  setSelected((cur) => (cur.includes(m.id) ? cur.filter((x) => x !== m.id) : [...cur, m.id]))
                }}
              />
            )
          })}
        </ul>
      )}
    </Sheet>
  )
}
