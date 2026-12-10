/** 削除したあとの通知に「元に戻す」を付ける（最近削除した記録から戻す） */
import { useCallback } from 'react'
import { db } from '../../db/db'
import { restoreFromTrash } from '../../db/trash'
import { useFeedback } from '../components/Feedback'

export function useDeletedToast() {
  const { toast } = useFeedback()
  return useCallback(
    (message: string, trashId: string | null) => {
      toast({
        message,
        action: trashId
          ? {
              label: '元に戻す',
              onClick: async () => {
                try {
                  const result = await restoreFromTrash(db, trashId)
                  toast(result.ok ? { message: '元に戻しました' } : { message: result.reason, tone: 'error' })
                } catch (e) {
                  toast({ message: `元に戻せませんでした：${(e as Error).message}`, tone: 'error' })
                }
              },
            }
          : undefined,
      })
    },
    [toast],
  )
}
