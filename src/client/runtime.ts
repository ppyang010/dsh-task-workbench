import type { RuntimeSnapshot, RuntimeStatus, SessionView } from '../shared/model.ts'
import { preserveArchivePanel } from './archive-navigation.ts'
import { isSidechat } from '../shared/sidechat.ts'

export interface Source<T> { getSnapshot(): T; subscribe(listener: () => void): () => void }
export interface SessionRow {
  blank?: boolean
  id: string; displayTitle?: string; title?: string; running?: boolean; updatedAt?: number
  origin?: string; parentId?: string; formatStatus?: string
}
export interface SessionList { phase: string; byId: Record<string, SessionRow> }
export interface WorkspaceRow { workspaceId: string; title?: string; path?: string; sessionIds: readonly string[] }
export interface WorkspaceList { items: readonly WorkspaceRow[]; archivedSessionIds: readonly string[]; phase: string }
export interface UiStatus {
  running?: boolean; completionUnread?: boolean; completionFailed?: boolean
  pendingInteraction?: { kind?: string; toolName?: string; questions?: readonly { question?: string; header?: string }[] }
}
export interface RuntimeContext { get(name: string): any }
export interface RuntimeFace {
  currentSession?(): string | undefined
  snapshot(): RuntimeSnapshot
  subscribe(listener: () => void): () => void
  refresh(): Promise<void>
  open(sessionId: string): Promise<void>
  rename(sessionId: string, title: string): Promise<void>
  prefixTitle?(sessionId: string, original: string, title: string): Promise<void>
  unarchive?(sessionId: string): Promise<void>
  archive?(sessionId: string): Promise<void>
}
const pendingLabels: Record<string, string> = { approval: '等待审批', 'plan-review': '等待方案确认', question: '等待回答' }

/** 只取当前待交互卡片面向用户的字段，绝不拼接工具参数、审批原始原因或方案正文。 */
function interactionLabel(pending: UiStatus['pendingInteraction']) {
  const text = (value: unknown) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 200) : ''
  if (pending?.kind === 'approval') {
    const tool = text(pending.toolName)
    return tool ? `请求使用工具「${tool}」` : ''
  }
  if (pending?.kind !== 'question' && pending?.kind !== 'plan-review') return ''
  const first = pending.questions?.[0]
  return text(first?.question) || text(first?.header)
}

/** 从宿主已经维护的摘要与状态派生；不加载每条会话正文、不创建 Agent。 */
export function deriveSessions(list: SessionList, workspaces: WorkspaceList, statuses: ReadonlyMap<string, UiStatus>, connected: boolean): RuntimeSnapshot {
  const owners = new Map<string, WorkspaceRow>()
  for (const ws of workspaces.items) for (const id of ws.sessionIds) if (!owners.has(id)) owners.set(id, ws)
  const archivedIds = new Set(workspaces.archivedSessionIds)
  const ready = list.phase === 'ready' && workspaces.phase === 'ready'
  const sessions: SessionView[] = Object.values(list.byId).map(row => {
    const sidechat = isSidechat(row.origin, row.parentId, row.displayTitle || row.title)
    const ws = owners.get(row.id) ?? (sidechat && row.parentId ? owners.get(row.parentId) : undefined)
    const native = statuses.get(row.id)
    const pending = native?.pendingInteraction
    const waitingLabel = connected && pending ? (Object.hasOwn(pendingLabels, pending.kind ?? '') ? pendingLabels[pending.kind!] : '等待回应') : undefined
    const activityDetail = waitingLabel ? interactionLabel(pending) : ''
    const running = native?.running ?? row.running
    const status: RuntimeStatus = !connected ? 'unknown' : waitingLabel ? 'waiting' : running === true ? 'running' : native?.completionUnread === true ? 'unread' : running === false ? 'idle' : 'unknown'
    const subagent = row.origin === 'subagent' && !sidechat
    return {
      id: row.id, title: row.title || row.displayTitle || `会话 ${row.id.slice(-8)}`,
      workspaceId: ws?.workspaceId ?? '',
      workspaceTitle: ws?.title || ws?.path?.split(/[\\/]/).filter(Boolean).at(-1) || '未分组',
      updatedAt: Number.isFinite(row.updatedAt) ? row.updatedAt! : 0,
      ...(row.blank !== undefined ? { blank: row.blank } : {}),
      status, archived: archivedIds.has(row.id), missing: false, subagent,
      ...(sidechat ? { sidechat: true } : {}),
      openable: ready && connected && !subagent && !archivedIds.has(row.id) && (row.formatStatus === undefined || row.formatStatus === 'current'),
      ...(waitingLabel ? { waitingLabel } : {}),
      ...(activityDetail ? { activityDetail } : {}),
      ...(status === 'unread' && native?.completionFailed ? { completionFailed: true } : {}),
    }
  })
  return { sessions, ready, connected }
}
/** 优先沿用筛选工作区，其次当前会话工作区；不自动发送消息。 */
export async function openNewSessionPage(ctx: RuntimeContext, preferredWorkspaceId?: string): Promise<void> {
  const navigation = ctx.get('uiWorkspace') as {
    selection: Source<{ sessionId?: string }>
    openWorkspace(id: string): Promise<void>
    clearMain(): void
  }
  const catalog = (ctx.get('workspaces') as { list: Source<WorkspaceList> }).list.getSnapshot()
  if (catalog.phase !== 'ready') throw new Error('工作区目录尚未就绪，请稍后重试')
  const preferred = catalog.items.find(item => item.workspaceId === preferredWorkspaceId)
  const currentId = navigation.selection.getSnapshot().sessionId
  const current = currentId ? catalog.items.find(item => item.sessionIds.includes(currentId)) : undefined
  const target = preferred ?? current
  if (target) {
    // 原生接口复用或准备空白会话，保留已有草稿，并负责主面板切换。
    await navigation.openWorkspace(target.workspaceId)
  } else navigation.clearMain()
}

export function createRuntime(ctx: RuntimeContext): RuntimeFace {
  const sessions = ctx.get('sessions') as { list: Source<SessionList>; refresh(): Promise<void> }
  const workspaces = ctx.get('workspaces') as { list: Source<WorkspaceList> }
  const ui = ctx.get('uiSession') as { sessionStatus: Source<Map<string, UiStatus>> }
  const connection = ctx.get('connection') as { state: Source<string | undefined> }
  const navigation = ctx.get('uiWorkspace') as { openSession(id: string): Promise<void> | void; selection?: Source<{sessionId?: string}> }
  const panel = ctx.get('layout')?.panelInfo as Source<{ activePanelId: string | null }> | undefined
  return {
    currentSession: () => panel?.getSnapshot().activePanelId ? undefined : navigation.selection?.getSnapshot().sessionId,
    snapshot: () => deriveSessions(sessions.list.getSnapshot(), workspaces.list.getSnapshot(), ui.sessionStatus.getSnapshot(), connection.state.getSnapshot() === 'connected'),
    subscribe: listener => {
      const disposers = [sessions.list, workspaces.list, ui.sessionStatus, connection.state].map(source => source.subscribe(listener))
      if (navigation.selection) disposers.push(navigation.selection.subscribe(listener))
      if (panel) disposers.push(panel.subscribe(listener))
      return () => { for (const dispose of disposers) dispose() }
    },
    refresh: async () => { await sessions.refresh() },
    open: async id => { await navigation.openSession(id) },
    unarchive: async id => {
      const native = ctx.get('workspaces')
      if (typeof native?.unarchiveSession !== 'function') throw new Error('当前 DSH 版本不支持取消归档')
      await native.unarchiveSession(id)
    },
    archive: async id => {
      // 原生监听器仍会对当前会话执行 clearMain；仅补偿它清除工作台面板的副作用。
      const native = ctx.get('workspaces')
      if (typeof native?.archiveSession !== 'function') throw new Error('当前 DSH 不支持工作台归档，请使用原生菜单')
      const releasePanel = preserveArchivePanel(ctx.get('layout'), ctx.get('uiWorkspace')?.selection, native.list, id, globalThis.document)
      try { await native.archiveSession(id, { stopActivity: false }) }
      catch (error) {
        const reason = error as { rpcError?: { code?: string }; message?: string }
        if (reason?.rpcError?.code === 'workspace/session-active') throw new Error('会话仍有运行中的任务或活动，未归档；请结束后重试')
        throw new Error(reason?.message || '原生归档失败，请刷新后确认状态')
      } finally { releasePanel() }
    },
    prefixTitle: async (id, original, title) => {
      const matches = () => {
        const row = sessions.list.getSnapshot().byId[id]
        return row?.title === original && !row.blank && row.origin !== 'side' && row.origin !== 'subagent' && !workspaces.list.getSnapshot().archivedSessionIds.includes(id)
      }
      if (!matches()) return
      await ctx.get('sessions').using(id, { source: 'workspaceOperation' }, async ({binding}: {binding: {sessionId: string; session: {rename(text:string): Promise<{ok:boolean}>}}}) => {
        if (binding.sessionId !== id || !matches()) return
        if (!(await binding.session.rename(title)).ok) throw new Error('编号未能写入原生标题')
      })
    },
    rename: async (id, title) => {
      // 沿用宿主侧边栏重命名调用链，由 using 负责引用的取得与释放。
      const result = await ctx.get('sessions').using(id, { source: 'workspaceOperation' }, (reference: { binding: { session: { rename(title: string): Promise<{ ok: boolean; error?: { message: string } }> } } }) => reference.binding.session.rename(title))
      if (!result.ok) throw new Error(result.error?.message || '会话名未保存，请稍后重试')
    },
  }
}
