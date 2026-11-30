import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { IdeasController } from '../ideas-controller.ts'
import type { SessionIdeaDraft } from '../../shared/ideas.ts'
import type { ArchiveBatchResult, BoardControllerFace } from '../../shared/model.ts'
import type { SummaryTarget, SummaryTask } from '../../shared/summary-tasks.ts'
import { Dialog } from './Dialog.tsx'

export function IdeaArchiveDialog({ target, task, taskError, ideas, board, starting, onStart, onFinish, onClose, onViewIdea }: {
  target: SummaryTarget
  task?: SummaryTask
  taskError?: string
  starting: boolean
  ideas: IdeasController
  board: BoardControllerFace
  onStart(): void
  onFinish(id: string): Promise<void>
  onClose(): void
  onViewIdea(id: string): void
}) {
  const [edited, setEdited] = useState<SessionIdeaDraft>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [savedId, setSavedId] = useState<string>()
  const [archiveResult, setArchiveResult] = useState<ArchiveBatchResult>()
  const operation = useRef(false)
  const runtime = useSyncExternalStore(board.subscribe, board.getSnapshot, board.getSnapshot)
  const ideaState = useSyncExternalStore(ideas.subscribe, ideas.getSnapshot, ideas.getSnapshot)
  const ideaId = task?.ideaId ?? savedId
  const draft = edited ?? (task?.status === 'ready' ? task.draft : undefined)
  const saved = ideaState.data.ideas.find(idea => idea.id === ideaId && idea.trashedAt === null && idea.sessionIds.includes(target.sessionId))
  const item = archiveResult?.items[0]
  const completed = task?.status === 'completed' || item?.ok
  const completing = task?.status === 'completing'
  const connected = runtime.connected
  useEffect(() => { if (connected) void ideas.refresh() }, [ideas, connected, task?.status])

  const archive = async () => {
    if (!ideaId || operation.current || item?.ok || !connected || !board.archiveSessions || (!saved && !draft)) return
    operation.current = true
    setBusy(true)
    setError('')
    let step: 'save' | 'archive' = saved ? 'archive' : 'save'
    try {
      if (!saved && draft) {
        if (!draft.title.trim() || !draft.content.trim()) return
        const value = { title: draft.title.trim(), content: draft.content.trim(), kind: 'spark' as const, tags: [], folderIds: [], sessionIds: [target.sessionId] }
        const confirmed = await ideas.command({ type: 'createIdea', id: ideaId, value })
        if (!confirmed) {
          const persisted = ideas.getSnapshot().data.ideas.find(idea => idea.id === ideaId && idea.trashedAt === null)
          if (!persisted || persisted.title !== value.title || persisted.content !== value.content || !persisted.sessionIds.includes(target.sessionId)) {
            setError(ideas.getSnapshot().error || '点子尚未确认保存，请重试。')
            return
          }
        }
      }
      setSavedId(ideaId)
      step = 'archive'
      const result = await board.archiveSessions([target.sessionId])
      setArchiveResult(result)
      if (result.items[0]?.ok) await onFinish(ideaId).catch(() => {
        setError('原会话已归档，摘要任务列表尚未同步。')
      })
    } catch {
      setError(step === 'save' ? '无法确认点子已保存，请重试。' : '暂时无法归档原会话，请重试。')
    } finally {
      operation.current = false
      setBusy(false)
    }
  }

  const close = () => { if (!operation.current) onClose() }
  const ready = !!draft || !!saved
  const canStart = !task || task.status === 'failed'
  return <Dialog title="记到点子并归档" description={`来源会话：${target.title}。摘要由 DSH 当前默认模型生成，点子保存成功后才会归档原会话。`} busy={busy} onClose={close} className="dtw-dialog-add">
    <form className="dtw-idea-editor" onSubmit={event => { event.preventDefault(); void archive() }}>
      <div className="dtw-idea-fields">
        {!ready && !taskError && !completing && !completed && task?.status !== 'failed' && <p role="status">{task ? '正在后台生成摘要，可以关闭此窗口，稍后从「摘要任务」查看。' : '正在提交摘要任务…'}</p>}
        {completing && <p role="status">正在后台保存点子并归档原会话…</p>}
        {completed && <p role="status">点子已保存，原会话已归档。</p>}
        {task?.status === 'ready' && task.completionError && <p role="alert">{task.completionError}</p>}
        {task?.status === 'failed' && <p role="alert">{task.error}</p>}
        {draft && !saved && ideaState.loaded && <>
          {draft.partial && <p role="status">对话较长，草稿根据最近的对话内容生成。</p>}
          <label>点子标题<input aria-label="摘要点子标题" maxLength={200} value={draft.title} disabled={busy} required onChange={event => setEdited({ ...draft, title: event.target.value })} /></label>
          <label>摘要<textarea aria-label="对话摘要" rows={10} maxLength={40000} value={draft.content} disabled={busy} required onChange={event => setEdited({ ...draft, content: event.target.value })} /></label>
        </>}
        {draft && !ideaState.loaded && <p role="status">正在核对点子保存状态…</p>}
        {saved && !completed && <p role="status">已保存点子「{saved.title}」。</p>}
        {item && !item.ok && <p role="alert">归档失败：{item.message}</p>}
        {archiveResult?.syncWarning && <p role="alert">{archiveResult.syncWarning}</p>}
        {(error || taskError || (!ideaState.loaded && ideaState.error)) && <p className="dtw-idea-error" role="alert">{error || taskError || ideaState.error}</p>}
      </div>
      <footer className="dtw-dialog-footer">
        <button type="button" className="dtw-button" disabled={busy} onClick={close}>关闭</button>
        {canStart && (task || taskError) && <button type="button" className="dtw-button dtw-button-primary" disabled={!connected || starting} onClick={onStart}>重新生成摘要</button>}
        {!ideaState.loaded && ideaState.error && <button type="button" className="dtw-button" disabled={!connected} onClick={() => { void ideas.refresh() }}>重新加载点子</button>}
        {saved && <button type="button" className="dtw-button" disabled={busy} onClick={() => onViewIdea(saved.id)}>查看点子</button>}
        {ready && !completed && !completing && <button type="submit" className="dtw-button dtw-button-primary" disabled={busy || !connected || !ideaState.loaded || runtime.loading || runtime.saving || (!saved && (!draft?.title.trim() || !draft.content.trim()))}>{busy ? (saved ? '正在归档…' : '正在保存点子…') : saved ? '重试归档' : '保存并归档'}</button>}
      </footer>
    </form>
  </Dialog>
}
