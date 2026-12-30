import type { NumberDirectory } from './numbers.ts'
import { numberedTitle, withoutNumber, splitTitle } from '../shared/session-number.ts'
import { RPC_NAMESPACE, initialState, stateSchema, sessionIdSchema, modelCatalogSchema, type ModelCatalog, type ArchiveBatchResult, type BoardState, type BoardControllerFace, type ClientState, type Command, type SessionView } from '../shared/model.ts'
import type { RuntimeFace } from './runtime.ts'
import { modelSelectionSchema, type ModelSelection } from '../shared/model.ts'
import { titleResult } from '../shared/title.ts'
import { recentSchema, type RecentRequest, type RecentControl } from '../shared/model.ts'

export interface RemoteFace { call(channel: string, endpoint: string, payload: unknown, signal?: AbortSignal): Promise<any> }
export class CatalogError extends Error {}

function missingCatalog(error: unknown, endpoint: string) {
  if (!error || typeof error !== 'object') return false
  const code = 'code' in error ? error.code : undefined
  return code === 'gateway/method-unavailable' || code === 'gateway/definition-unavailable' ||
    (error instanceof Error && error.message === `transport failure for /api/${endpoint}: HTTP 404`)
}
export class BoardController implements BoardControllerFace {
  private state: ClientState = { board: initialState(), sessions: [], loading: true, saving: false, connected: false, runtimeReady: false }
  private listeners = new Set<() => void>()
  private stopped = false
  private prefixTimers = new Map<string, { original: string; timer: ReturnType<typeof setTimeout> }>()
  private writing = new Set<string>()
  private prefix(session: SessionView, title: string) {
    const id = session.id
    const previous = this.prefixTimers.get(id)
    if (session.title === title && !previous) return
    const classified = this.state.board.titleHistory?.some(r => r.sessionId === id && numberedTitle(r.applied, session.number) === title)
    const eligible = this.runtime.prefixTitle && session.openable && !session.blank && !session.sidechat && !session.subagent && !session.archived &&
      session.title !== title && !!withoutNumber(session.title) && (classified || session.status === 'idle' || session.status === 'unread')
    if (previous && (!eligible || previous.original !== session.title)) {
      clearTimeout(previous.timer); this.prefixTimers.delete(id)
    }
    if (!eligible || this.prefixTimers.has(id) || this.writing.has(id)) return
    const timer = setTimeout(async () => {
      this.prefixTimers.delete(id)
      if (this.stopped || !this.state.connected || this.state.saving || this.numbers?.get(id) !== session.number) return
      this.writing.add(id)
      try { await this.runtime.prefixTitle?.(id, session.title, title) }
      catch { this.patch({error:'会话编号未写入原生标题，工作台仍保留原编号。'}) }
      finally { this.writing.delete(id) }
    }, classified ? 100 : 10000)
    this.prefixTimers.set(id, {original:session.title, timer})
  }
  private unbind?: () => void
  private poll?: ReturnType<typeof setInterval>
  private active = 0
  private inflight?: Promise<void>
  private pending = new Set<AbortController>()
  private currentId?: string
  private firstSnapshot = true
  private recentQueue = Promise.resolve()
  private syncRecent(request: RecentRequest) {
    this.recentQueue = this.recentQueue.then(async () => {
      if (this.stopped) return
      const abort = new AbortController()
      this.pending.add(abort)
      try {
        const reply = await this.rpc.call('/api', `${RPC_NAMESPACE}/recent`, { args: { request } }, AbortSignal.any([abort.signal, AbortSignal.timeout(6000)]))
        if (!reply?.ok || !reply.value?.ok) throw new Error('最近会话不可用')
        this.patch({ recent: recentSchema.parse(reply.value.value), recentError: false })
      } catch {
        this.patch({ recentError: true })
      } finally { this.pending.delete(abort) }
    })
  }
  collapseRecent = (collapsed: boolean) => this.syncRecent({ type: 'collapse', collapsed })
  controlRecent = (request: RecentControl) => this.syncRecent(request)
  constructor(private rpc: RemoteFace, private runtime: RuntimeFace, readonly modelWorkspaces?: BoardControllerFace['modelWorkspaces'], private numbers?: NumberDirectory) {}
  getSnapshot = (): ClientState => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private patch(patch: Partial<ClientState>): void {
    if (this.stopped) return
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }
  private syncRuntime = (): void => {
    const next = this.runtime.snapshot()
    if (next.ready && next.connected) this.numbers?.update(next.sessions)
    // 仅从连续的已连接状态估计观测时长，切换连接或退出运行态后重新计时。
    const previous = new Map(this.state.sessions.filter(session => session.observedSince).map(session => [session.id, session.observedSince]))
    const now = Date.now()
    const sessions = next.sessions.map(session => {
      const number = this.numbers?.get(session.id)
      const reservedNumber = this.numbers?.preview(session.id)
      const title = numberedTitle(session.title, number)
      if (number && next.ready && next.connected) this.prefix({...session, number}, title)
      const running = next.ready && next.connected && session.status === 'running'
      return reservedNumber || running ? { ...session, title, reservedNumber, ...(number ? {number} : {}), ...(running ? {observedSince: previous.get(session.id) ?? now} : {}) } : session
    })
    const byId = new Map(sessions.map(session => [session.id, session]))
    const missing: SessionView[] = this.state.board.entries.filter(entry => !byId.has(entry.sessionId)).map(entry => ({
      id: entry.sessionId, title: next.ready ? '原会话已不可用' : '会话资料待同步', workspaceId: '', workspaceTitle: '待同步',
      updatedAt: 0, status: 'unknown', archived: false, missing: next.ready && next.connected, subagent: false, openable: false,
    }))
    const reconnected = next.connected && !this.state.connected
    if (this.runtime.currentSession && next.ready && next.connected) {
      const id = this.runtime.currentSession()
      const recent = this.state.recent?.visits
      const newlyArchived = recent?.some(item => byId.get(item.id)?.archived && !this.state.sessions.some(s => s.id === item.id && s.archived))
      const current = id ? byId.get(id) : undefined
      if (!id) this.currentId = undefined
      if (id && id !== this.currentId && current?.openable && !current.archived && !current.subagent) {
        this.currentId = id
        this.syncRecent({ type: 'visit', id, initial: this.firstSnapshot })
      } else if (this.firstSnapshot || reconnected || newlyArchived) this.syncRecent({ type: 'read' })
      this.firstSnapshot = false
    }
    this.patch({ sessions: [...sessions, ...missing], connected: next.connected, runtimeReady: next.ready })
    if (reconnected) void this.refresh()
  }
  start(): () => void {
    const release = this.runtime.subscribe(this.syncRuntime)
    const stopNumbers = this.numbers?.subscribe(this.syncRuntime)
    this.unbind = () => { release(); stopNumbers?.() }
    this.syncRuntime()
    void this.refresh()
    // 运行状态直接订阅宿主。这里只拉轻量关注关系，用于其他窗口与自动纳入同步。
    this.poll = setInterval(() => { if (this.active > 0 && globalThis.document?.visibilityState !== 'hidden' && this.state.connected && !this.state.saving) void this.refresh() }, 3000)
    return () => this.dispose()
  }
  activate(): () => void {
    this.active += 1
    if (this.runtime.currentSession && this.state.connected) this.syncRecent({ type: 'read' })
    void this.refresh()
    return () => { this.active = Math.max(0, this.active - 1) }
  }
  private async request(method: string, payload: unknown): Promise<BoardState> {
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), 12000)
    this.pending.add(abort)
    try {
      const transport = await this.rpc.call('/api', `${RPC_NAMESPACE}/${method}`, { args: payload }, abort.signal)
      if (!transport?.ok) throw new Error('无法连接关注服务，请确认插件宿主已启用')
      const result = transport.value
      if (!result?.ok) throw new Error(result?.error?.message || '关注操作未保存，请稍后重试')
      return stateSchema.parse(result.value)
    } catch (error) {
      if (abort.signal.aborted) throw new Error('关注操作请求超时，请刷新确认保存结果')
      throw error
    } finally { clearTimeout(timer); this.pending.delete(abort) }
  }
  private accept(board: BoardState): void {
    if (board.revision < this.state.board.revision) return
    this.patch({ board, loading: false, error: undefined })
    this.numbers?.syncHistory(board.titleHistory ?? [], board.revealedNumberIds)
    this.syncRuntime()
  }
  async refresh(): Promise<void> {
    if (this.stopped) return
    if (this.inflight) return this.inflight
    this.inflight = (async () => {
      try { this.accept(await this.request('read', {})) }
      catch (error) { this.patch({ loading: false, error: error instanceof Error ? error.message : '关注数据同步失败，请稍后重试' }) }
    })().finally(() => { this.inflight = undefined })
    return this.inflight
  }
  loadModelCatalog = async (signal: AbortSignal): Promise<ModelCatalog> => {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(12000)])
    // 只有宿主缺少新接口时才尝试旧路径，两次请求共用超时与取消信号。
    for (const endpoint of ['models/catalog', 'session/modelCatalog']) {
      deadline.throwIfAborted()
      let response
      try {
        response = await this.rpc.call('/api', endpoint, { args: {} }, deadline)
        if (!response?.ok) throw response?.error
      } catch (error) {
        signal.throwIfAborted()
        if (deadline.aborted) throw new CatalogError('读取模型目录超时，请稍后重试。')
        if (missingCatalog(error, endpoint)) continue
        if (error instanceof Error && /HTTP 40[13]$/.test(error.message)) throw new CatalogError('无权读取模型目录，请检查 DSH 访问权限。')
        throw new CatalogError(response ? 'DSH 模型目录服务暂不可用。' : '无法连接 DSH，请检查连接后重试。')
      }
      deadline.throwIfAborted()
      const catalog = modelCatalogSchema.safeParse(response.value)
      if (!catalog.success) throw new CatalogError('DSH 模型目录格式不兼容，请检查工作台版本。')
      return catalog.data
    }
    throw new CatalogError('当前 DSH 缺少模型目录接口，请检查版本。')
  }
  async command(command: Command): Promise<boolean> {
    if (this.state.saving || this.state.loading || !this.state.connected) return false
    this.patch({ saving: true, error: undefined })
    try { this.accept(await this.request('mutate', { request: command })); return true }
    catch (error) { const message = error instanceof Error ? error.message : '关注操作未保存'; await this.refresh(); this.patch({ error: message }); return false }
    finally { this.patch({ saving: false }) }
  }
  async openSession(id: string): Promise<boolean> {
    try {
      if (!this.state.connected) throw new Error('与 DSH 的连接已断开，请等待重新连接')
      let target = this.state.sessions.find(session => session.id === id)
      if (!target || target.missing) { await this.runtime.refresh(); this.syncRuntime(); target = this.state.sessions.find(session => session.id === id) }
      if (!target || target.missing) throw new Error('原会话已不可用；关注记录保留，可以手动取消关注')
      if (target.archived) throw new Error('原会话已归档，请先在 DSH 原生界面恢复后再打开')
      if (!target.openable) throw new Error('会话目录尚未就绪或格式暂不兼容，请刷新后重试')
      // DSH 原子完成原会话选择、原生输入区域切换与主面板关闭。
      await this.runtime.open(id)
      return true
    } catch (error) { this.patch({ error: error instanceof Error ? error.message : '暂时无法打开原会话' }); return false }
  }
  private async titleCall(method: string, args: unknown, signal: AbortSignal) {
    const response = await this.rpc.call('/api', `${RPC_NAMESPACE}/${method}`, { args }, signal)
    if (!response?.ok) throw new Error('无法连接智能命名服务')
    if (!response.value?.ok) throw new Error(response.value?.error?.message || '智能命名失败，请重试')
    return response.value.value
  }
  async titleModel(signal: AbortSignal) {
    return modelSelectionSchema.parse(await this.titleCall('titleModel', {}, AbortSignal.any([signal, AbortSignal.timeout(12000)])))
  }
  async suggestTitle(sessionId: string, expectedModel: ModelSelection, signal: AbortSignal) {
    const key = { sessionId, requestId: crypto.randomUUID() }
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(65000)])
    deadline.throwIfAborted()
    const cancel = () => { void this.titleCall('cancelTitle', { request: key }, AbortSignal.timeout(5000)).catch(() => {}) }
    deadline.addEventListener('abort', cancel, { once: true })
    try {
      const result = titleResult.parse(await this.titleCall('suggestTitle', { request: { ...key, expectedModel } }, deadline))
      deadline.throwIfAborted()
      if (result.sessionId !== sessionId || result.requestId !== key.requestId) throw new Error('标题请求已失效')
      return result
    } finally { deadline.removeEventListener('abort', cancel) }
  }
  async renameSession(id: string, title: string, expectedTitle?: string, options?: { undo?: boolean; trigger?: 'focus' | 'completed'; signal?: AbortSignal }): Promise<boolean> {
    if (this.stopped || this.state.saving || this.state.loading) return false
    if (expectedTitle !== undefined) this.syncRuntime()
    const number = this.numbers?.get(id) ?? (expectedTitle !== undefined && splitTitle(title).type ? this.numbers?.preview(id) : undefined)
    const name = numberedTitle(title, number).trim()
    const target = this.state.sessions.find(session => session.id === id)
    if (!withoutNumber(name)) { this.patch({ error: '会话名不能为空' }); return false }
    if (expectedTitle !== undefined && !options?.undo && name.length > 80) { this.patch({error:'含编号的标题请控制在 80 字符以内'}); return false }
    if (!this.state.connected || !this.state.runtimeReady || !target?.openable || target.missing || target.archived || target.subagent) {
      this.patch({ error: '当前会话不可修改名称，请确认连接正常且会话未归档' }); return false
    }
    if (target.sidechat) { this.patch({ error: '请在原侧聊界面管理会话名称' }); return false }
    if (expectedTitle !== undefined && target.title !== numberedTitle(expectedTitle, target.number)) {
      this.patch({ error: '会话名已变化，未覆盖新名称。请重新打开智能命名。' }); return false
    }
    if (name === target.title && this.runtime.snapshot().sessions.find(s => s.id === id)?.title === name) { this.clearError(); return true }
    this.patch({ saving: true, error: undefined })
    try {
      if (options?.trigger) {
        const allowed = await this.titleCall('allowDirectTitle', { request: { sessionId: id, original: expectedTitle, trigger: options.trigger } }, AbortSignal.timeout(12000))
        const latest = this.runtime.snapshot()
        const row = latest.sessions.find(s => s.id === id)
        if (allowed !== true || !latest.ready || !latest.connected || !row?.openable || row.title !== expectedTitle || !['idle', 'unread'].includes(row.status) || row.archived || row.sidechat || row.subagent || row.missing) {
          this.patch({ error: '已保护原标题，仅生成建议，请手动确认。' }); return false
        }
      }
      if (options?.signal?.aborted || this.stopped) return false
      await this.runtime.rename(id, name)
      // 原生接口在确认后更新宿主标题投影，看板直接同步同一份目录。
      this.syncRuntime()
      if (expectedTitle !== undefined && this.runtime.snapshot().sessions.find(session => session.id === id)?.title !== name) {
        this.patch({ error: '已提交改名，但当前标题与预期不一致，请核对原会话。' })
        return false
      }
      const previous = this.state.board.titleHistory?.find(item => item.sessionId === id)
      const record = options?.undo || expectedTitle === undefined ? previous : { sessionId: id, previous: expectedTitle, applied: name }
      if (record) {
        try { this.accept(await this.request('mutate', { request: { type: 'titleHistory', record, remove: options?.undo === true || expectedTitle === undefined } })) }
        catch { this.patch({ error: '名称已修改，但撤销记录未能同步，请核对会话。' }) }
      }
      return true
    } catch (error) { this.patch({ error: error instanceof Error ? error.message : '会话名未保存，请稍后重试' }); return false }
    finally { this.patch({ saving: false }) }
  }
  async unarchiveSession(id: string): Promise<boolean> {
    if (this.stopped || this.state.saving || this.state.loading) return false
    this.patch({ saving: true, error: undefined })
    try {
      this.syncRuntime()
      const target = this.state.sessions.find(session => session.id === id)
      if (!this.state.connected || !this.state.runtimeReady || !target || target.missing || target.subagent) throw new Error('原会话暂不可用，请刷新后重试')
      if (target.archived) {
        if (!this.runtime.unarchive) throw new Error('当前 DSH 版本不支持取消归档')
        await this.runtime.unarchive(id)
        this.syncRuntime()
      }
      return true
    } catch (error) {
      this.patch({ error: error instanceof Error ? error.message : '取消归档失败，请刷新确认后重试' })
      return false
    } finally { this.patch({ saving: false }) }
  }
  async archiveSessions(sessionIds: string[]): Promise<ArchiveBatchResult> {
    if (this.stopped || this.state.saving || this.state.loading) throw new Error('正在处理其他操作，请稍后重试')
    if (!sessionIds.length || sessionIds.length > 500 || sessionIds.some(id => !sessionIdSchema.safeParse(id).success)) throw new Error('请选择 1–500 条有效会话')
    const targets = [...new Set(sessionIds)].map(id => ({ id, title: this.state.sessions.find(s => s.id === id)?.title ?? id }))
    const result: ArchiveBatchResult = { items: [] }
    this.patch({ saving: true, error: undefined })
    try {
      for (const { id, title } of targets) {
        try {
          if (this.stopped || !this.state.connected) throw new Error('连接已断开，未继续归档；请刷新确认后重试')
          this.syncRuntime()
          const target = this.state.sessions.find(s => s.id === id)
          if (!this.state.runtimeReady || !target || target.missing || target.subagent) throw new Error('会话目录未就绪或会话不可用，未归档')
          if (target.archived) { result.items.push({ sessionId: id, title, ok: true, message: '已归档，无需重复操作' }); continue }
          if (!target.openable) throw new Error('会话格式不兼容或不可用，未归档')
          if (!this.runtime.archive) throw new Error('当前 DSH 不支持工作台归档')
          // 不以客户端的空闲状态代替原生活动检查，也不强制停止。
          await this.runtime.archive(id)
          result.items.push({ sessionId: id, title, ok: true, message: '已归档' })
        } catch (error) {
          result.items.push({ sessionId: id, title, ok: false, message: error instanceof Error ? error.message : '归档失败，请刷新确认后重试' })
        }
      }
      this.syncRuntime()
      // 归档与关注存储不是同一事务；成功后单独同步，失败不谎报原生归档失败。
      await this.inflight
      await this.refresh()
      if (this.state.error) result.syncWarning = `归档结果已记录，但关注同步失败：${this.state.error}。请稍后刷新；不要重复归档成功项。`
      return result
    } finally { this.patch({ saving: false }) }
  }
  clearError(): void { this.patch({ error: undefined }) }
  dispose(): void {
    this.stopped = true
    this.prefixTimers.forEach(({timer}) => clearTimeout(timer)); this.prefixTimers.clear()
    this.unbind?.()
    clearInterval(this.poll)
    for (const abort of this.pending) abort.abort()
    this.pending.clear(); this.listeners.clear()
  }
}
