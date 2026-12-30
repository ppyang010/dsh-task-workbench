import { DOMAIN_NAME, commandSchema, initialState, stateSchema, type BoardState, type Command, type ModelSelection, type WatchEntry } from '../shared/model.ts'

import { splitTitle } from '../shared/session-number.ts'

export class WorkbenchError extends Error {
  constructor(public code: string, message: string) { super(message) }
}
export interface StateMedium {
  get(): unknown
  set(state: BoardState): Promise<void>
}
export interface DomainFacility {
  open(spec: unknown): Promise<{ global: StateMedium; close(): Promise<void> }>
}

/** 关注记录只有一个串行写入口；持久化成功以后才发布新状态。 */
export class WatchStore {
  private state: BoardState
  private tail: Promise<unknown> = Promise.resolve()
  private closing = false
  constructor(private medium: StateMedium, private clock: () => number = Date.now) {
    this.state = stateSchema.parse(medium.get())
  }
  snapshot(): BoardState { return structuredClone(this.state) }
  get autoCompleteSummary(): boolean { return this.state.settings.autoCompleteSummary }
  get lockedModelSelection(): ModelSelection | undefined {
    const settings = this.state.settings
    return settings.lockDefaultModel ? { ...settings.defaultModelSelection } : undefined
  }
  workspaceModel(id: string): ModelSelection | undefined {
    const entry = this.state.workspaceModels?.find(item => item.workspaceId === id)
    return entry && { ...entry.selection }
  }
  configureDefaultModel(request: Extract<Command, { type: 'defaultModelLock' | 'defaultModelSelection' | 'workspaceModel' }>, validate: (selection: ModelSelection) => Promise<void>): Promise<BoardState> {
    return this.enqueue(async draft => {
      if (request.type === 'workspaceModel') {
        const entries = (draft.workspaceModels ?? []).filter(item => item.workspaceId !== request.workspaceId)
        if (request.selection) {
          await validate(request.selection)
          entries.push({ workspaceId: request.workspaceId, selection: request.selection })
        }
        if (entries.length) draft.workspaceModels = entries
        else delete draft.workspaceModels
        return
      }
      if (request.type === 'defaultModelSelection' || request.enabled) {
        await validate(request.type === 'defaultModelSelection' ? request.selection : draft.settings.defaultModelSelection)
      }
      this.apply(draft, request)
    })
  }
  private enqueue(job: (draft: BoardState) => void | Promise<void>): Promise<BoardState> {
    if (this.closing) return Promise.reject(new WorkbenchError('closed', '关注存储已关闭'))
    const run = this.tail.then(async () => {
      const draft = structuredClone(this.state)
      await job(draft)
      if (JSON.stringify(draft) === JSON.stringify(this.state)) return this.snapshot()
      draft.revision = this.state.revision + 1
      const next = stateSchema.parse(draft)
      await this.medium.set(structuredClone(next))
      this.state = next
      return this.snapshot()
    })
    this.tail = run.catch(() => undefined)
    return run
  }
  async command(raw: unknown, allowedIds?: ReadonlySet<string>): Promise<BoardState> {
    const parsed = commandSchema.safeParse(raw)
    if (!parsed.success) throw new WorkbenchError('invalid_input', '操作参数无效，请检查分类、会话 ID 或备注长度')
    const request = parsed.data
    return this.enqueue(draft => this.apply(draft, request, allowedIds))
  }
  private apply(draft: BoardState, request: Command, allowedIds?: ReadonlySet<string>): void {
    if (request.type === 'workspaceModel') throw new WorkbenchError('invalid_input', '请先校验工作区和模型')
    const now = this.clock()
    if (request.type === 'orderCards') {
      if (draft.revision !== request.expectedRevision) throw new WorkbenchError('position_conflict', '看板有更新，请刷新后重新排序')
      const { action, members } = request
      const selected = new Set(request.sessionIds)
      const owners = new Map(members.map(m => [m.sessionId, m.workspaceId]))
      if (owners.size !== members.length || ((action === 'up' || action === 'down') && selected.size !== 1)) {
        throw new WorkbenchError('invalid_input', '排序范围无效')
      }
      // 只替换同一分类、工作区和置顶状态的原有槽位。按看板顺序收集，忽略勾选先后。
      const groups = new Map<string, number[]>()
      let matched = 0
      draft.entries.forEach((entry, index) => {
        if (!owners.has(entry.sessionId) || entry.columnId === 'completed') return
        if (selected.has(entry.sessionId)) matched++
        const key = JSON.stringify([entry.columnId, owners.get(entry.sessionId), !!entry.pinned])
        const indices = groups.get(key) ?? []
        indices.push(index)
        groups.set(key, indices)
      })
      if (matched !== selected.size) throw new WorkbenchError('position_conflict', '所选卡片已变更，请重新选择')
      for (const indices of groups.values()) {
        const entries = indices.map(index => draft.entries[index])
        const chosen = entries.filter(entry => selected.has(entry.sessionId))
        if (!chosen.length) continue
        if (action === 'pin' || action === 'unpin') {
          for (const entry of chosen) {
            if (action === 'pin') entry.pinned = true
            else delete entry.pinned
          }
          continue
        }
        const rest = entries.filter(entry => !selected.has(entry.sessionId))
        const at = entries.indexOf(chosen[0])
        const target = action === 'top' ? 0 : action === 'bottom' ? rest.length : Math.max(0, at + (action === 'up' ? -1 : 1))
        rest.splice(target, 0, ...chosen)
        indices.forEach((index, i) => { draft.entries[index] = rest[i] })
      }
      return
    }
    if (request.type === 'titleOptions') { draft.titleOptions = request.value; return }
    if (request.type === 'titleHistory') {
      const { record, remove } = request
      const history = draft.titleHistory ?? []
      const current = history.find(item => item.sessionId === record.sessionId)
      if (remove && (current?.applied !== record.applied || current.previous !== record.previous)) return
      // 之后手动修改或撤销分类标题时，保留已公开的固定号。
      if (current && splitTitle(current.applied).type && !draft.revealedNumberIds?.includes(record.sessionId)) {
        draft.revealedNumberIds = [...(draft.revealedNumberIds ?? []), record.sessionId]
      }
      draft.titleHistory = history.filter(item => item.sessionId !== record.sessionId)
      if (!remove) draft.titleHistory = [...draft.titleHistory.slice(-19999), record]
      return
    }
    if (request.type === 'organize') {
      const ids = new Set(request.sessionIds)
      const targets = draft.entries.filter(entry => ids.has(entry.sessionId))
      if (request.expectedRevision !== draft.revision || targets.length !== ids.size || targets.some(entry =>
        entry.pinned || (entry.columnId !== 'focus' && entry.columnId !== 'completed') ||
        (request.action === 'focus' && entry.columnId !== 'completed') || request.action === entry.columnId)) {
        throw new WorkbenchError('position_conflict', '关注状态已变化，请重新选择要整理的会话')
      }
      // 保留原先的相对顺序，整批只写一次。归档始终走单独的原生确认流程。
      for (const { sessionId } of targets) {
        if (request.action === 'unfollow') this.apply(draft, { type: 'unfollow', sessionId })
        else this.apply(draft, { type: 'move', sessionId, columnId: request.action })
      }
      return
    }
    if (request.type === 'unfollowMany') {
      // 同一草稿内处理并只保存一次；已取消项跳过，避免部分成功。
      for (const sessionId of new Set(request.sessionIds)) {
        if (draft.entries.some(entry => entry.sessionId === sessionId)) this.apply(draft, { type: 'unfollow', sessionId }, allowedIds)
      }
      return
    }
    if (request.type === 'settings') { draft.settings.autoCollect = request.autoCollect; return }
    if (request.type === 'defaultModelLock') { draft.settings.lockDefaultModel = request.enabled; return }
    if (request.type === 'defaultModelSelection') { draft.settings.defaultModelSelection = request.selection; return }
    if (request.type === 'sidechatSettings') { draft.settings.autoCollectSidechat = request.enabled; return }
    if (request.type === 'chatBackground') { draft.settings.chatBackground = { ...request.value, color: request.value.color.toLowerCase() }; return }
    if (request.type === 'chatAvatars') { draft.settings.chatAvatars = { ...request.value }; return }
    if (request.type === 'chatMarkers') { draft.settings.chatMarkers = { ...request.value }; return }
    if (request.type === 'copySettings') { draft.settings.copySessionName = request.includeName; return }
    if (request.type === 'autoCompleteSummary') { draft.settings.autoCompleteSummary = request.enabled; return }
    if (request.type === 'mirrorActivity') { draft.settings.mirrorActivity = request.enabled; return }
    if (request.type === 'add') {
      const ids = [...new Set(request.sessionIds)]
      if (!allowedIds || ids.some(id => !allowedIds.has(id))) throw new WorkbenchError('session_unavailable', '部分会话已归档、已删除、属于子代理或暂不可用，请刷新后重新选择')
      draft.excludedSessionIds = draft.excludedSessionIds.filter(id => !ids.includes(id))
      for (const sessionId of ids) {
        if (draft.entries.some(entry => entry.sessionId === sessionId)) continue
        const removed = draft.removedEntries.find(item => item.entry.sessionId === sessionId)
        const added: WatchEntry = removed
          ? { ...removed.entry, columnId: request.columnId, updatedAt: now, version: removed.entry.version + 1 }
          : { sessionId, columnId: request.columnId, note: '', source: 'manual', addedAt: now, updatedAt: now, version: 1 }
        if (added.columnId === 'completed') added.stageCompletedAt = removed?.entry.stageCompletedAt ?? now
        else delete added.stageCompletedAt
        draft.entries.push(added)
        draft.removedEntries = draft.removedEntries.filter(item => item.entry.sessionId !== sessionId)
      }
      return
    }
    if (request.type === 'restore') {
      if (draft.entries.some(entry => entry.sessionId === request.sessionId)) return
      if (!draft.excludedSessionIds.includes(request.sessionId)) throw new WorkbenchError('not_removed', '此会话不在已取消关注列表，请刷新后重试')
      if (!allowedIds?.has(request.sessionId)) throw new WorkbenchError('session_unavailable', '此会话已归档、已删除、属于子代理或暂不可用，无法恢复关注')
      const removed = draft.removedEntries.find(item => item.entry.sessionId === request.sessionId)
      const entry = removed
        ? { ...removed.entry, updatedAt: now, version: removed.entry.version + 1 }
        : { sessionId: request.sessionId, columnId: 'focus' as const, note: '', source: 'manual' as const, addedAt: now, updatedAt: now, version: 1 }
      const at = removed?.beforeSessionId
        ? draft.entries.findIndex(item => item.sessionId === removed.beforeSessionId && item.columnId === entry.columnId)
        : -1
      if (at < 0) draft.entries.push(entry)
      else draft.entries.splice(at, 0, entry)
      draft.excludedSessionIds = draft.excludedSessionIds.filter(id => id !== request.sessionId)
      draft.removedEntries = draft.removedEntries.filter(item => item.entry.sessionId !== request.sessionId)
      return
    }
    if (request.type === 'unfollow') {
      const at = draft.entries.findIndex(entry => entry.sessionId === request.sessionId)
      const entry = draft.entries[at]
      if (entry && !draft.removedEntries.some(item => item.entry.sessionId === request.sessionId)) {
        const next = draft.entries.slice(at + 1).find(item => item.columnId === entry.columnId)
        draft.removedEntries.push({ entry, removedAt: now, ...(next ? { beforeSessionId: next.sessionId } : {}) })
      }
      draft.entries = draft.entries.filter(entry => entry.sessionId !== request.sessionId)
      if (!draft.excludedSessionIds.includes(request.sessionId)) draft.excludedSessionIds.push(request.sessionId)
      return
    }
    const entry = draft.entries.find(entry => entry.sessionId === request.sessionId)
    if (!entry) throw new WorkbenchError('not_followed', '此会话已取消关注，请刷新看板')
    if (request.type === 'note') {
      if (entry.version !== request.expectedVersion) throw new WorkbenchError('version_conflict', '此卡片已在其他窗口更新。已保留当前输入，请检查最新卡片后再次保存')
      if (entry.note === request.note) return
      entry.note = request.note
      entry.version += 1
      entry.updatedAt = now
      return
    }
    if (request.beforeSessionId === request.sessionId) return
    const anchor = request.beforeSessionId ? draft.entries.find(entry => entry.sessionId === request.beforeSessionId) : undefined
    if (request.beforeSessionId && (!anchor || anchor.columnId !== request.columnId)) throw new WorkbenchError('position_conflict', '目标卡片的位置已变更，请刷新后重新移动')
    draft.entries = draft.entries.filter(item => item !== entry)
    if (entry.columnId !== request.columnId) {
      entry.columnId = request.columnId
      if (entry.columnId === 'completed') entry.stageCompletedAt = now
      else delete entry.stageCompletedAt
      entry.version += 1
      entry.updatedAt = now
    }
    const at = anchor ? draft.entries.findIndex(item => item.sessionId === anchor.sessionId) : -1
    if (at < 0) draft.entries.push(entry)
    else draft.entries.splice(at, 0, entry)
  }
  /** 只根据宿主明确的归档集合移除关注；在串行写队列内读取最新集合。 */
  reconcileArchived(getArchivedIds: () => readonly string[]): Promise<BoardState> {
    return this.enqueue(draft => {
      const archived = new Set(getArchivedIds())
      const ids = draft.entries.filter(entry => archived.has(entry.sessionId)).map(entry => entry.sessionId)
      for (const sessionId of ids) this.apply(draft, { type: 'unfollow', sessionId })
    })
  }
  /** 自动纳入只新增关注，既不重排已有卡片，也不复活手动排除项。 */
  autoCollect(sessionId: string, source: 'auto' | 'sidechat' = 'auto'): Promise<BoardState> {
    return this.enqueue(draft => {
      const enabled = source === 'sidechat' ? draft.settings.autoCollectSidechat : draft.settings.autoCollect
      if (!enabled || draft.excludedSessionIds.includes(sessionId) || draft.entries.some(entry => entry.sessionId === sessionId)) return
      const now = this.clock()
      draft.entries.push({ sessionId, columnId: 'focus', note: '', source, addedAt: now, updatedAt: now, version: 1 })
    })
  }
  async drain(): Promise<void> { this.closing = true; await this.tail }
}

export async function openWatchStore(facility: DomainFacility) {
  const domain = await facility.open({
    name: DOMAIN_NAME, version: 1, layout: 'single', tables: {},
    global: { schema: stateSchema, initial: initialState() },
  })
  try {
    const store = new WatchStore(domain.global)
    return { store, close: async () => { await store.drain(); await domain.close() } }
  } catch (error) { await domain.close(); throw error }
}
