import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { IDEAS_RPC } from '../shared/ideas.ts'
import { summaryTargetSchema } from '../shared/summary-tasks.ts'
import type { SummaryTasks } from './summary-tasks.ts'
import { completeSummary } from './complete-summary.ts'
import { WorkbenchError, type WatchStore } from './store.ts'
import type { IdeasStore } from './ideas-store.ts'
import { generateSessionIdeaDraft } from './session-idea-draft.ts'

/** 同一宿主的认证 RPC，不读取旧工作台、不开放新的网络监听。 */
export class IdeasRemote extends TypertRemoteService {
  constructor(ctx: any, private stores: { ideas: Promise<IdeasStore>; summaries: Promise<SummaryTasks>; watch: Promise<WatchStore | undefined> }) { super(ctx, IDEAS_RPC) }
  @Remote('read')
  async read() { return this.respond(async () => (await this.stores.ideas).readLatest()) }
  @Remote('mutate')
  async mutate(request: unknown) { return this.respond(async () => (await this.stores.ideas).command(request)) }
  @Remote('summaryTasks')
  async summaryTasks() { return this.respond(async () => (await this.stores.summaries).snapshot()) }
  @Remote({ name: 'startSummary', resources: { session: value => summaryTargetSchema.parse(value).sessionId } })
  async startSummary(target: unknown) { return this.respond(() => this.enqueueSummary(target, false)) }
  @Remote({ name: 'startAutomaticSummary', resources: { session: value => summaryTargetSchema.parse(value).sessionId } })
  async startAutomaticSummary(target: unknown) { return this.respond(() => this.enqueueSummary(target, true)) }
  private async enqueueSummary(target: unknown, automatic: boolean) {
    const parsed = summaryTargetSchema.safeParse(target)
    if (!parsed.success) throw new WorkbenchError('invalid_input', '没有有效的来源会话')
    const query = this.ctx.get('sessionQuery')
    const models = this.ctx.get('agentDefaultModel')
    const llm = this.ctx.get('llm')
    const watch = await this.stores.watch
    const autoComplete = automatic && watch?.autoCompleteSummary === true
    const registry = this.ctx.get('workspaceRegistry')
    return (await this.stores.summaries).start(parsed.data, signal => generateSessionIdeaDraft({
      readSession: query?.readSession?.bind(query),
      currentSelection: models?.currentSelection?.bind(models),
      stream: llm?.stream?.bind(llm),
    }, parsed.data.sessionId, signal), () => this.ctx.logger?.warn('摘要结果暂未写入存储'), {
      enabled: () => autoComplete && watch?.autoCompleteSummary === true,
      run: async (task, signal) => completeSummary(task, await this.stores.ideas, registry, signal),
    })
  }
  @Remote('finishSummary')
  async finishSummary(ideaId: unknown) { return this.respond(async () => {
    const tasks = await this.stores.summaries
    const state = tasks.snapshot()
    const task = state.tasks.find(entry => entry.ideaId === ideaId && entry.status === 'ready')
    if (!task) return state
    const registry = this.ctx.get('workspaceRegistry')
    const ideas = await this.stores.ideas
    const saved = (await ideas.readLatest()).ideas.find(idea => idea.id === task.ideaId && idea.sessionIds.includes(task.sessionId) && idea.trashedAt === null)
    if (!saved || !registry?.archivedSessionIds.includes(task.sessionId)) return state
    return tasks.remove(task.ideaId)
  }) }
  @Remote('discardSummary')
  async discardSummary(ideaId: unknown) { return this.respond(async () => {
    if (typeof ideaId !== 'string') throw new WorkbenchError('invalid_input', '摘要任务编号无效')
    return (await this.stores.summaries).remove(ideaId)
  }) }
  private async respond(operation: () => Promise<unknown>) {
    try { return { ok: true, value: await operation() } }
    catch (error) {
      if (error instanceof WorkbenchError) return { ok: false, error: { code: error.code, message: error.message } }
      this.ctx.logger?.warn('随记数据暂不可用，请检查独立存储')
      return { ok: false, error: { code: 'unavailable', message: '随记数据暂不可用，已保留原记录，请稍后重试' } }
    }
  }
}
