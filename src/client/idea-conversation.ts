import type { IdeasControllerFace } from '../shared/ideas.ts'
import type { RuntimeContext, WorkspaceList } from './runtime.ts'

export interface IdeaWorkspace { id: string; title: string }
interface Submission {
  requestId: string
  workspaceId: string
  text: string
  sessionId?: string
  workspaceAttachFailed?: boolean
  sent: boolean
  linked: boolean
  busy: boolean
}
interface NativeConversation {
  workspaces(): { current: string; items: IdeaWorkspace[] }
  create(workspaceId: string): Promise<{ sessionId: string; workspaceAttachFailed?: boolean }>
  send(sessionId: string, text: string, requestId: string): Promise<void>
  open(sessionId: string): Promise<void>
}

/** 保留未完成的提交，离开面板后仍可在同一页面继续。 */
export class IdeaConversation {
  private pending = new Map<string, Submission>()

  constructor(private native: NativeConversation, private ideas: Pick<IdeasControllerFace, 'command' | 'getSnapshot'>) {}
  workspaces() { return this.native.workspaces() }
  get(ideaId: string): Readonly<Submission> | undefined { return this.pending.get(ideaId) }

  async submit(ideaId: string, workspaceId: string, text: string): Promise<void> {
    const idea = this.ideas.getSnapshot().data.ideas.find(item => item.id === ideaId)
    let entry = this.pending.get(ideaId)
    if (entry?.busy) return
    if (!entry) {
      if (!idea || idea.trashedAt !== null) throw new Error('随记已不可用，请返回刷新。')
      if (idea.sessionIds.length >= 20) throw new Error('随记已关联 20 条会话，请先移除一条关联。')
      if (!text.trim()) throw new Error('请输入要发送的消息。')
      entry = { requestId: globalThis.crypto.randomUUID(), workspaceId, text, sent: false, linked: false, busy: false }
      this.pending.set(ideaId, entry)
    }
    entry.busy = true
    try {
      if (!entry.sessionId) {
        try { Object.assign(entry, await this.native.create(entry.workspaceId)) }
        catch (reason) { this.pending.delete(ideaId); throw reason }
      }
      const sessionId = entry.sessionId
      if (!sessionId) throw new Error('未收到新对话编号，请核对原生会话列表。')
      if (entry.workspaceAttachFailed) throw new Error('新对话已创建，但未能加入所选工作区。你可以打开它检查工作区。')
      if (!entry.sent) {
        await this.native.send(sessionId, entry.text, entry.requestId)
        entry.sent = true
      }
      if (!entry.linked) {
        const ok = await this.ideas.command({ type: 'linkSession', id: ideaId, sessionId })
        const saved = this.ideas.getSnapshot().data.ideas.find(item => item.id === ideaId)
        if (!ok && !saved?.sessionIds.includes(sessionId)) throw new Error(this.ideas.getSnapshot().error || '消息已发送，关联尚未保存，请重试。')
        entry.linked = true
      }
      await this.native.open(sessionId)
      this.pending.delete(ideaId)
    } finally { entry.busy = false }
  }

  async open(ideaId: string): Promise<void> {
    const entry = this.pending.get(ideaId)
    if (entry?.sessionId) await this.native.open(entry.sessionId)
  }
}

type Result<T> = { ok: true; value: T } | { ok: false; error: { code?: string; message?: string; details?: { sessionId?: string } } }

export function createIdeaConversation(ctx: RuntimeContext, ideas: IdeasControllerFace) {
  const sessions = ctx.get('sessions') as {
    create(options: { workspaceId?: string }): Promise<string | Result<{ sessionId: string }>>
    using<T>(id: string, options: { source: string }, handler: (ref: { binding: { session: {
      prompt(content: Array<{ type: 'text'; text: string }>, mode: 'queue', signal: undefined, requestId: string): Promise<Result<unknown>>
    } } }) => Promise<T>): Promise<T>
  }
  const workspaces = ctx.get('workspaces') as { list: { getSnapshot(): WorkspaceList } }
  const navigation = ctx.get('uiWorkspace') as { selection: { getSnapshot(): { sessionId?: string } }; openSession(id: string): Promise<void> | void }
  return new IdeaConversation({
    workspaces: () => {
      const catalog = workspaces.list.getSnapshot()
      if (catalog.phase !== 'ready') throw new Error('工作区目录尚未就绪，请稍后重试。')
      const sessionId = navigation.selection.getSnapshot().sessionId
      const items = catalog.items.map(item => ({ id: item.workspaceId, path: item.path, title: item.title || item.path?.split(/[\\/]/).filter(Boolean).at(-1) || item.workspaceId }))
      return { items, current: catalog.items.find(item => sessionId && item.sessionIds.includes(sessionId))?.workspaceId ?? items[0]?.id ?? '' }
    },
    create: async workspaceId => {
      if (typeof sessions.create !== 'function') throw new Error('当前 DSH 版本不支持从随记新建会话。')
      const result = await sessions.create(workspaceId ? { workspaceId } : {})
      if (typeof result === 'string') return { sessionId: result }
      if (!result.ok) {
        if (result.error.code === 'session/workspace-attach-failed' && result.error.details?.sessionId) {
          return { sessionId: result.error.details.sessionId, workspaceAttachFailed: true }
        }
        throw new Error(result.error.message || '新对话创建失败，请重试。')
      }
      return { sessionId: result.value.sessionId }
    },
    send: async (sessionId, text, requestId) => {
      const result = await sessions.using(sessionId, { source: 'workspaceOperation' }, ref => ref.binding.session.prompt([{ type: 'text', text }], 'queue', undefined, requestId))
      if (!result.ok) throw new Error(result.error.message || '首条消息发送失败，请重试。')
    },
    open: async id => { await navigation.openSession(id) },
  }, ideas)
}
