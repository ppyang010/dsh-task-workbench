import { initialSummaryState, summaryIsActive, summaryStateSchema, type SummaryState, type SummaryTarget, type SummaryTask } from '../shared/summary-tasks.ts'
import type { SessionIdeaDraft } from '../shared/ideas.ts'
import { WorkbenchError } from './store.ts'

interface Medium { get(): unknown; set(state: SummaryState): Promise<void> }

/** 宿主拥有生成任务的生命周期，客户端只负责提交与读取。 */
export class SummaryTasks {
  private state: SummaryState
  private tail: Promise<unknown> = Promise.resolve()
  private running = new Map<string, AbortController>()
  private closed = false

  constructor(private medium: Medium) { this.state = summaryStateSchema.parse(medium.get()) }
  snapshot(): SummaryState { return structuredClone(this.state) }

  private update(change: (draft: SummaryState) => boolean): Promise<SummaryState> {
    const operation = this.tail.then(async () => {
      if (this.closed) throw new WorkbenchError('closed', '摘要任务服务已关闭')
      const next = this.snapshot()
      if (!change(next)) return this.snapshot()
      next.revision++
      await this.medium.set(summaryStateSchema.parse(next))
      this.state = next
      return this.snapshot()
    })
    this.tail = operation.catch(() => undefined)
    return operation
  }

  recover(): Promise<SummaryState> {
    return this.update(state => {
      if (!state.tasks.some(summaryIsActive)) return false
      state.tasks = state.tasks.map(task => {
        if (task.status === 'completing') return { ...task, status: 'ready', completionError: '宿主重启时自动处理已中断。请打开草稿查看保存状态。' }
        if (task.status === 'running') return { ...task, status: 'failed', error: '宿主已重启，原任务中断。可以重新生成。' }
        return task
      })
      return true
    })
  }

  async start(target: SummaryTarget, generate: (signal: AbortSignal) => Promise<SessionIdeaDraft>, onStorageError: () => void, autoComplete?: { enabled(): boolean; run(task: Extract<SummaryTask, { status: 'completing' }>, signal: AbortSignal): Promise<void> }): Promise<SummaryState> {
    let ideaId: string | undefined
    const accepted = await this.update(state => {
      const previous = state.tasks.find(task => task.sessionId === target.sessionId)
      if (previous && previous.status !== 'failed') return false
      if (state.tasks.filter(task => task.status === 'running').length >= 3) throw new WorkbenchError('summary_limit', '已有 3 个摘要正在生成，请稍后重试')
      if (!previous && state.tasks.length >= 100) {
        const oldest = state.tasks.findLastIndex(task => task.status === 'completed')
        if (oldest === -1) throw new WorkbenchError('summary_limit', '待处理摘要已达 100 条，请先处理已有草稿')
        state.tasks.splice(oldest, 1)
      }
      ideaId = previous?.ideaId ?? globalThis.crypto.randomUUID()
      state.tasks = [{ ...target, ideaId, status: 'running' }, ...state.tasks.filter(task => task.sessionId !== target.sessionId)]
      return true
    })
    if (!ideaId || this.closed) return accepted
    const abort = new AbortController()
    this.running.set(ideaId, abort)
    const id = ideaId
    void Promise.resolve().then(() => generate(abort.signal)).then(
      async draft => {
        const record = { ...target, ideaId: id, draft }
        if (!autoComplete?.enabled()) return this.settle({ ...record, status: 'ready' })
        const task = { ...record, status: 'completing' as const }
        await this.settle(task)
        if (abort.signal.aborted) return
        if (!autoComplete.enabled()) return this.settle({ ...record, status: 'ready' })
        try { await autoComplete.run(task, abort.signal) }
        catch (error) {
          if (abort.signal.aborted) return
          return this.settle({ ...record, status: 'ready', completionError: error instanceof WorkbenchError ? error.message : '自动完成失败，请打开草稿查看保存状态。' })
        }
        return this.settle({ ...target, ideaId: id, status: 'completed' })
      },
      error => this.settle({ ...target, ideaId: id, status: 'failed', error: error instanceof WorkbenchError ? error.message : '生成摘要失败，请重试。' }),
    ).catch(async () => {
      if (this.closed) return
      onStorageError()
      await this.settle({ ...target, ideaId: id, status: 'failed', error: '摘要结果未能保存，请重试生成。' }).catch(() => undefined)
    }).finally(() => { if (this.running.get(id) === abort) this.running.delete(id) })
    return accepted
  }

  private settle(next: SummaryTask): Promise<SummaryState> {
    return this.update(state => {
      const index = state.tasks.findIndex(task => task.ideaId === next.ideaId && summaryIsActive(task))
      if (index === -1) return false
      const current = state.tasks[index]
      state.tasks[index] = current.status === 'completing' && next.status === 'failed'
        ? { ...current, status: 'ready', completionError: next.error }
        : next
      return true
    })
  }

  remove(ideaId: string): Promise<SummaryState> {
    return this.update(state => {
      const next = state.tasks.filter(task => task.ideaId !== ideaId || summaryIsActive(task))
      if (next.length === state.tasks.length) return false
      state.tasks = next
      return true
    })
  }

  async close(): Promise<void> {
    this.closed = true
    for (const controller of this.running.values()) controller.abort()
    await this.tail
  }
}

export async function openSummaryTasks(facility: { open(spec: unknown): Promise<{ global: Medium; close(): Promise<void> }> }) {
  const domain = await facility.open({ name: 'ppyang010_task_workbench_summaries', version: 1, layout: 'single', tables: {}, global: { schema: summaryStateSchema, initial: initialSummaryState() } })
  try {
    const store = new SummaryTasks(domain.global)
    await store.recover()
    return { store, close: async () => { await store.close(); await domain.close() } }
  } catch (error) { await domain.close(); throw error }
}
