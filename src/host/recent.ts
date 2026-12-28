import { RECENT_LIMITS, recentRequest, recentSchema, type RecentState } from '../shared/model.ts'

interface RecentFacility {
  open(spec: unknown): Promise<{ global: { get(): unknown; set(value: RecentState): Promise<void> }; close(): Promise<void> }>
}

/** 访问与折叠独立保存，不推进看板版本，也不影响备注编辑或排序。 */
export async function openRecent(facility: RecentFacility, archived: () => readonly string[], now = Date.now) {
  const domain = await facility.open({ name: 'ppyang010_task_recent', version: 1, layout: 'single', tables: {},
    global: { schema: recentSchema, initial: { visits: [], collapsed: false } } })
  let tail = Promise.resolve()
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  // 宿主持续计时，即使所有面板均已卸载。定时器只发起检查，过期前续时不会被旧任务覆盖。
  function schedule(until?: number) {
    clearTimeout(timer)
    if (closed || !until) return
    timer = setTimeout(() => {
      void run({ type: 'read' }).catch(() => schedule(now() + 10000))
    }, Math.max(0, until - now()))
    timer.unref?.()
  }
  function run(raw: unknown) {
      if (closed) throw new Error('最近会话已关闭')
      const action = recentRequest.parse(raw)
      const task = tail.then(async () => {
        const state = recentSchema.parse(domain.global.get())
        const before = JSON.stringify(state)
        const time = now()
        if (state.expandedUntil && time >= state.expandedUntil) delete state.expandedUntil
        const excluded = new Set(archived())
        const visits = state.visits.filter(item => !excluded.has(item.id))
        state.visits = visits
        if (action.type === 'remove') {
          state.visits = visits.filter(item => item.id !== action.id)
          // 移除最后一条后，重启时不要把宿主自动恢复的当前会话重新填回。
          if (visits.length && !state.visits.length) state.emptiedByUser = true
        }
        if (action.type === 'visit' && !excluded.has(action.id) && !(action.initial && (visits.length || state.emptiedByUser))) {
          delete state.emptiedByUser
          state.visits = [{ id: action.id, at: time }, ...visits.filter(item => item.id !== action.id)].slice(0, RECENT_LIMITS.stored)
        }
        if (action.type === 'duration') state.minutes = action.minutes
        if (action.type === 'collapse') state.collapsed = action.collapsed
        if (state.collapsed || state.visits.length <= RECENT_LIMITS.preview || (action.type === 'expand' && !action.expanded)) {
          delete state.expandedUntil
        } else if (action.type === 'expand' || (state.expandedUntil !== undefined && (action.type === 'activity' || action.type === 'duration'))) {
          const minutes = state.minutes ?? 5
          state.expandedUntil = minutes ? time + minutes * 60000 : 0
        }
        if (JSON.stringify(state) !== before) await domain.global.set(state)
        schedule(state.expandedUntil)
        return state
      })
      tail = task.then(() => {}, () => {})
      return task
  }
  try { await run({ type: 'read' }) } catch (error) { await domain.close(); throw error }
  return {
    run,
    async close() { closed = true; clearTimeout(timer); await tail; await domain.close() },
  }
}
