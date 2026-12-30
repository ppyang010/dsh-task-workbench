import type { ArchiveBatchResult } from '../../shared/model.ts'

/** 只有每个目标都有明确的成功回执，且没有同步警告，才自动关闭。 */
export function archiveFeedback(targets: readonly {id:string; title:string}[], result: ArchiveBatchResult, previous?: ArchiveBatchResult) {
  const replies = new Map(result.items.map(item => [item.sessionId, item]))
  const done = new Map(previous?.items.filter(item => item.ok).map(item => [item.sessionId, item]))
  const items = targets.map(({id,title}) => done.get(id) ?? replies.get(id) ?? {
    sessionId: id, title, ok: false, message: '未收到归档结果，请刷新确认。',
  })
  const success = items.length > 0 && !result.syncWarning && items.every(item => item.ok)
  return { result: {...result, items}, notice: success ? (items.length === 1 ? '会话已归档' : `已归档 ${items.length} 条会话`) : '' }
}
