import type { SummaryTask } from '../shared/summary-tasks.ts'
import type { IdeasStore } from './ideas-store.ts'
import { WorkbenchError } from './store.ts'

export interface SummaryArchiveRegistry {
  archivedSessionIds: readonly string[]
  archiveSession?(id: string, options: { stopActivity: false }): Promise<void>
}

export async function completeSummary(task: Extract<SummaryTask, { status: 'completing' }>, ideas: IdeasStore, registry: SummaryArchiveRegistry, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  try {
    await ideas.command({ type: 'createIdea', id: task.ideaId, value: {
      title: task.draft.title, content: task.draft.content, kind: 'spark', tags: [], folderIds: [], sessionIds: [task.sessionId],
    } }, signal)
  } catch {
    throw new WorkbenchError('summary_save_failed', '点子保存失败，草稿已保留。打开草稿可重试保存。')
  }
  signal.throwIfAborted()
  if (registry.archivedSessionIds.includes(task.sessionId)) return
  try {
    if (!registry.archiveSession) throw new Error('归档服务不可用')
    await registry.archiveSession(task.sessionId, { stopActivity: false })
  } catch {
    // 原生服务拒绝归档仍有活动的会话，保留点子供单独重试。
    if (!registry.archivedSessionIds.includes(task.sessionId)) {
      throw new WorkbenchError('summary_archive_failed', '点子已保存，原会话归档未完成。打开任务可单独重试归档。')
    }
  }
}
