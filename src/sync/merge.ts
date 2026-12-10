/**
 * 取り込みの判定（DB に触れない純粋な処理）。
 *
 * まとまりごとに、版の新しい方を採用する。この端末で変えた版が負けるとき、
 * 相手の版がそれをもとにしていなければ「重なった」と判断し、負けた版を「以前の内容」に残す
 * （内容が同じなら残さない。自動の版は残さない）。
 */
import { hashAggregate } from '../db/aggregates'
import type { SyncMetaRow } from '../db/db'
import type { SyncItem } from './local'
import { stampAuthor } from './stamp'

/** ほかの端末の同期ファイルの内容をまとめ、キーごとに最も新しい版を残す */
export function collectRemote(states: SyncItem[][]): Map<string, SyncItem> {
  const best = new Map<string, SyncItem>()
  for (const items of states) {
    for (const item of items) {
      const current = best.get(item.k)
      if (!current || item.v > current.v) best.set(item.k, item)
    }
  }
  return best
}

export function itemHash(item: SyncItem): string {
  return item.d || !item.data ? '' : hashAggregate(item.data)
}

export type Decision = 'keep' | 'take' | 'take-conflict'

/**
 * 1つのまとまりについて、取り込むかどうか。
 * local はこの端末の版（変更の見つけ方を済ませたあとのもの）。
 */
export function decide(local: SyncMetaRow | undefined, remote: SyncItem, deviceId: string, remoteHash = itemHash(remote)): Decision {
  if (!local) return 'take'
  if (remote.v <= local.v) return 'keep'
  const mine = stampAuthor(local.v) === deviceId && !local.a
  const conflict = mine && remote.b !== local.v && local.h !== remoteHash
  return conflict ? 'take-conflict' : 'take'
}

/** 取り込む版の一覧（判定の結果、取り込むものだけ） */
export function planPull(
  localMeta: Map<string, SyncMetaRow>,
  remote: Map<string, SyncItem>,
  deviceId: string,
): { item: SyncItem; decision: Exclude<Decision, 'keep'> }[] {
  const out: { item: SyncItem; decision: Exclude<Decision, 'keep'> }[] = []
  for (const item of remote.values()) {
    const decision = decide(localMeta.get(item.k), item, deviceId)
    if (decision !== 'keep') out.push({ item, decision })
  }
  return out
}
