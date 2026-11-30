import { useRef, useState } from 'react'
import type { Idea } from '../../shared/ideas.ts'
import type { IdeaConversation, IdeaWorkspace } from '../idea-conversation.ts'
import { Dialog } from './Dialog.tsx'

export function IdeaConversationDialog({ idea, initialText, catalog, conversation, connected, onBack }: {
  idea: Idea
  initialText: string
  catalog: { current: string; items: IdeaWorkspace[] }
  conversation: IdeaConversation
  connected: boolean
  onBack(): void
}) {
  const [text, setText] = useState(() => conversation.get(idea.id)?.text ?? initialText)
  const [workspace, setWorkspace] = useState(() => conversation.get(idea.id)?.workspaceId ?? catalog.current)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const locked = useRef(false)
  const attempt = conversation.get(idea.id)
  const allowed = !!attempt || idea.sessionIds.length < 20
  const close = () => { if (!locked.current) onBack() }
  const run = async (openOnly = false) => {
    if (locked.current || !connected || !allowed) return
    locked.current = true
    setBusy(true)
    setError('')
    try {
      if (openOnly) await conversation.open(idea.id)
      else await conversation.submit(idea.id, workspace, text)
      onBack()
    } catch (reason) { setError(reason instanceof Error ? reason.message : '提交未完成，请重试。') }
    finally { locked.current = false; setBusy(false) }
  }
  return <Dialog title="提交到新对话" description="确认后会在所选工作区新建对话，并把下方内容发送给 AI。" busy={busy} onClose={close} className="dtw-dialog-add">
    <form className="dtw-idea-editor" onSubmit={event => { event.preventDefault(); void run() }}>
      <div className="dtw-idea-fields">
        <label>工作区<select aria-label="新对话工作区" value={workspace} disabled={busy || !!attempt} onChange={event => setWorkspace(event.target.value)}>
          {!catalog.items.some(item => item.id === workspace) && <option value={workspace}>{workspace || 'DSH 默认位置'}</option>}
          {catalog.items.map(item => <option value={item.id} key={item.id}>{item.title}</option>)}
        </select></label>
        <label>首条消息<textarea aria-label="新对话首条消息" data-dtw-initial-focus value={text} rows={12} required disabled={busy || !!attempt} onChange={event => setText(event.target.value)} /></label>
        {attempt?.workspaceAttachFailed && <p role="status">新对话已创建，工作区关联未完成。</p>}
        {attempt?.sessionId && !attempt.sent && !attempt.workspaceAttachFailed && <p role="status">新对话已创建。再次发送会沿用这条对话。</p>}
        {attempt?.sent && <p role="status">首条消息已发送。{attempt.linked ? '新对话已关联到点子。' : '关联尚未保存。'}</p>}
        {!allowed && <p role="alert">点子已关联 20 条会话，请先移除一条关联。</p>}
        {error && <p className="dtw-idea-error" role="alert">{error}</p>}
      </div>
      <footer className="dtw-dialog-footer">
        <button type="button" className="dtw-button" disabled={busy} onClick={close}>返回点子</button>
        {((attempt?.sent && !attempt.linked) || attempt?.workspaceAttachFailed) && <button type="button" className="dtw-button" disabled={busy || !connected || attempt.busy} onClick={() => { void run(true) }}>打开新对话</button>}
        <button type="submit" className="dtw-button dtw-button-primary" disabled={busy || !!attempt?.busy || !connected || !allowed || !!attempt?.workspaceAttachFailed || !text.trim()}>
          {busy ? '正在提交…' : attempt?.linked ? '打开新对话' : attempt?.sent ? '重试关联' : attempt?.sessionId ? '重试发送' : '创建并发送'}
        </button>
      </footer>
    </form>
  </Dialog>
}
