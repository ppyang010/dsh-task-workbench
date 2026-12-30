import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { chunkBytes, diagramAsset, beautifulAsset, type DiagramKind } from '../shared/diagram.ts'
import { watchArchived } from './archive-watch.ts'
import { TitleSuggestions } from './title.ts'
import { directTitleRequest, titleKey, titleRequest } from '../shared/title.ts'
import type { SummaryServices } from './session-idea-draft.ts'
import { RPC_NAMESPACE } from '../shared/model.ts'
import { installDefaultModelLock } from './default-model-lock.ts'
import { installWorkspaceModels, openModelRecords } from './workspace-model.ts'
import { openWatchStore, WorkbenchError } from './store.ts'
import { WorkbenchService, type HostServices } from './service.ts'
import { openConfiguredIdeasStore } from './obsidian-ideas.ts'
import { IdeasRemote } from './ideas-remote.ts'
import { openSummaryTasks } from './summary-tasks.ts'
import { createIdeaCaptureTool, IDEA_CAPTURE_GUIDANCE } from './idea-capture-tool.ts'
import { openGroupOrderStore } from './group-order-store.ts'
import { GroupOrderRemote } from './group-order-remote.ts'
import { openRecent } from './recent.ts'
import { outlineRequest, turnRequest } from '../shared/outline.ts'
import { anchorSeq, batchText, outlineText, turnText } from './outline.ts'
import { openTurnMarks } from './turn-marks.ts'
import { isSidechat } from '../shared/sidechat.ts'
import { openNumbers } from './session-number.ts'
import { fileCopyRequest, copyArtifactFile } from './artifact-clipboard.ts'

export const name = 'ppyang010-task-workbench'
export const inject = ['storageDomain', 'sessionQuery', 'workspaceRegistry']

/** 关注数据通过宿主认证 RPC 通道访问，不注册额外 HTTP 路由。 */
class WorkbenchRemote extends TypertRemoteService {
  constructor(ctx: any, private workbench: { ready: Promise<WorkbenchService>; titles: TitleSuggestions; recent: ReturnType<typeof openRecent>; marks: ReturnType<typeof openTurnMarks>; numbers: ReturnType<typeof openNumbers> }) { super(ctx, RPC_NAMESPACE) }
  @Remote('sessionNumbers')
  async sessionNumbers(request: unknown) { return this.respond(async () => (await this.workbench.numbers).ledger.read(request)) }
  @Remote({ name: 'turnAction', resources: { session: value => turnRequest.parse(value).sessionId } })
  async turnAction(request: unknown) { return this.respond(async () => {
    const action = turnRequest.parse(request)
    if (action.type === 'anchor') return anchorSeq(await this.ctx.get('sessionQuery').readSession(action.sessionId), action.turn)
    if (action.type === 'batch') return batchText(await this.ctx.get('sessionQuery').readSession(action.sessionId), action.turns)
    if (action.type === 'text') return turnText(await this.ctx.get('sessionQuery').readSession(action.sessionId), action.turn)
    return (await this.workbench.marks).run(action)
  }) }
  @Remote('recent')
  async recent(request: unknown) { return this.respond(async () => (await this.workbench.recent).run(request)) }
  private diagramFiles = new Map<DiagramKind, Promise<Buffer>>()
  // 只传固定静态资源，不接收会话、图表源码、任意路径或网址。
  @Remote('diagramChunk')
  async diagramChunk(index: unknown) { return this.assetChunk('native', index) }
  @Remote('beautifulChunk')
  async beautifulChunk(index: unknown) { return this.assetChunk('beautiful', index) }
  private assetChunk(kind: DiagramKind, index: unknown) { return this.respond(async () => {
    const start = z.number().int().min(0).max(7).parse(index) * chunkBytes
    const asset = kind === 'beautiful' ? beautifulAsset : diagramAsset
    if (!this.diagramFiles.has(kind)) this.diagramFiles.set(kind, readFile(new URL(`../vendor/mermaid/${asset}`, import.meta.url)).catch(error => { this.diagramFiles.delete(kind); throw error }))
    const bytes = await this.diagramFiles.get(kind)!
    if (start >= bytes.length) throw new Error('资源分段超出范围')
    return { data: bytes.subarray(start, start + chunkBytes).toString('base64'), count: Math.ceil(bytes.length / chunkBytes) }
  }) }
  @Remote({ name: 'copyArtifact', resources: { session: value => fileCopyRequest.parse(value).sessionId } })
  async copyArtifact(request: unknown) { return this.respond(async () => {
    const {sessionId,turn,path} = fileCopyRequest.parse(request)
    const history = await this.ctx.get('sessionQuery').readSession(sessionId)
    return copyArtifactFile(history, turn, path)
  }) }
  @Remote({ name: 'outline', resources: { session: value => outlineRequest.parse(value).sessionId } })
  async outline(request: unknown) { return this.respond(async () => {
    const { sessionId } = outlineRequest.parse(request)
    return outlineText(await this.ctx.get('sessionQuery').readSession(sessionId))
  }) }
  @Remote('titleModel')
  async titleModel() { return this.respond(async () => this.workbench.titles.model()) }
  @Remote({ name: 'allowDirectTitle', resources: { session: value => directTitleRequest.parse(value).sessionId } })
  async allowDirectTitle(request: unknown) { return this.respond(async () => {
    const { sessionId, original, trigger } = directTitleRequest.parse(request)
    return (await this.workbench.ready).allowDirectTitle(sessionId, original, trigger)
  }) }
  @Remote({ name: 'suggestTitle', resources: { session: value => titleRequest.parse(value).sessionId } })
  async suggestTitle(request: unknown) { return this.respond(() => this.workbench.titles.suggest(request)) }
  @Remote({ name: 'cancelTitle', resources: { session: value => titleKey.parse(value).sessionId } })
  async cancelTitle(request: unknown) { return this.respond(async () => { this.workbench.titles.cancel(request); return true }) }
  @Remote('read')
  async read() { return this.respond(async () => {
    const service = await this.workbench.ready
    await service.reconcileArchived()
    return service.read()
  }) }
  @Remote('mutate')
  async mutate(request: unknown) { return this.respond(async () => (await this.workbench.ready).mutate(request)) }
  private async respond(operation: () => Promise<unknown>) {
    try { return { ok: true, value: await operation() } }
    catch (error) {
      if (error instanceof WorkbenchError) return { ok: false, error: { code: error.code, message: error.message } }
      this.ctx.logger?.warn('关注数据暂不可用，请检查存储与会话目录服务')
      return { ok: false, error: { code: 'unavailable', message: '关注数据暂不可用，已保留原记录，请稍后重试' } }
    }
  }
}
export function apply(ctx: any): void {
  const opened = openWatchStore(ctx.get('storageDomain'))
  const modelRecords = openModelRecords(ctx.get('storageDomain'))
  void modelRecords.catch(() => ctx.logger?.warn('工作区模型自动选择记录不可用'))
  let validateDefaultModel: HostServices['validateDefaultModel']
  let workspaceModelsReady = false
  let services: SummaryServices = {}
  const titles = new TitleSuggestions(() => services)
  ctx.inject(['agentDefaultModel', 'llm'], (modelCtx: any) => {
    modelCtx.inject(['sessionController', 'agents'], (scope: any) => {
      scope.effect(async () => {
        const { store } = await opened
        try {
          const dispose = installWorkspaceModels(scope.get('sessionController'), {
            records: await modelRecords,
            getAgent: id => scope.get('agents').get(id),
            workspace: path => ctx.get('workspaceRegistry').list().find((w: { path: string }) => w.path === path)?.id,
            selection: id => store.workspaceModel(id),
            global: () => modelCtx.get('agentDefaultModel').currentSelection(),
            validate: async (selection, workspaceId) => {
              if (!validateDefaultModel) throw new Error('模型服务尚未就绪')
              await validateDefaultModel(selection, workspaceId)
            },
            warn: () => ctx.logger?.warn('工作区模型暂不可用，保留原生默认选择'),
          })
          workspaceModelsReady = true
          return () => { workspaceModelsReady = false; dispose() }
        } catch { ctx.logger?.warn('工作区默认模型未接入原生新建会话入口') }
      }, '工作区默认模型')
    })
    modelCtx.effect(() => {
      const query = ctx.get('sessionQuery')
      const models = modelCtx.get('agentDefaultModel')
      const llm = modelCtx.get('llm')
      services = { readSession: query.readSession.bind(query), currentSelection: () => models.currentSelection(), stream: request => llm.stream(request) }
      return () => { titles.dispose(); services = {} }
    }, '工作台智能命名')
    modelCtx.effect(async () => {
      const { store } = await opened
      try {
        const dispose = installDefaultModelLock(modelCtx.get('agentDefaultModel'), () => store.lockedModelSelection)
        validateDefaultModel = async (selection, workspaceId) => {
          const llm = modelCtx.get('llm')
          if (workspaceId && !workspaceModelsReady) throw new WorkbenchError('unavailable', '工作区模型服务尚未就绪')
          try {
            if (workspaceId && !await llm.isModelInCatalog(selection.provider, selection.model)) throw new Error('模型不在目录中')
            await llm.resolveCallConfig(selection)
          }
          catch { throw new WorkbenchError('model_unavailable', '所选模型或推理强度当前不可用，请检查模型提供方配置') }
        }
        return () => { validateDefaultModel = undefined; dispose() }
      } catch {
        ctx.logger?.warn('宿主默认模型接口不可用，工作台未接入默认模型锁定')
      }
    }, 'task-workbench: default model lock')
  })
  const ready = opened.then(({ store }) => new WorkbenchService(store, {
    sessionQuery: ctx.get('sessionQuery'), workspaceRegistry: ctx.get('workspaceRegistry'),
    validateDefaultModel: async (selection, workspaceId) => {
      if (!validateDefaultModel) throw new WorkbenchError('unavailable', '当前 DSH 未提供默认模型锁定所需的服务')
      await validateDefaultModel(selection, workspaceId)
    },
  } as HostServices))
  void ready.catch(() => { ctx.logger?.warn('我的关注初始化失败，未重置已有数据') })
  const recent = openRecent(ctx.get('storageDomain'), () => ctx.get('workspaceRegistry').archivedSessionIds)
  void recent.catch(() => ctx.logger?.warn('最近会话存储暂不可用'))
  const marks = openTurnMarks(ctx.get('storageDomain'))
  void marks.catch(() => ctx.logger?.warn('大纲标记存储暂不可用'))
  const numbers = openNumbers(ctx)
  void numbers.catch(() => ctx.logger?.warn('会话编号初始化失败，保留原有编号数据'))
  ctx.plugin(WorkbenchRemote, { ready, titles, recent, marks, numbers })
  const openedIdeas = openConfiguredIdeasStore(ctx.get('storageDomain'))
  const ideasReady = openedIdeas.then(({ store }) => store)
  void ideasReady.catch(() => { ctx.logger?.warn('独立随记库初始化失败，未重置已有数据') })
  const openedSummaries = openSummaryTasks(ctx.get('storageDomain'))
  const summariesReady = openedSummaries.then(({ store }) => store)
  void summariesReady.catch(() => { ctx.logger?.warn('摘要任务初始化失败') })
  ctx.plugin(IdeasRemote, { ideas: ideasReady, summaries: summariesReady, watch: opened.then(({ store }) => store, () => undefined) })
  const openedGroupOrder = openGroupOrderStore(ctx.get('storageDomain'))
  const groupOrderReady = Promise.all([openedGroupOrder, opened]).then(([order, watch]) => ({ order: order.store, watch: watch.store, registry: ctx.get('workspaceRegistry') }))
  void groupOrderReady.catch(() => { ctx.logger?.warn('分组顺序存储初始化失败，原有关注数据未改变') })
  ctx.plugin(GroupOrderRemote, groupOrderReady)
  ctx.on('session/event', (session: any, event: any) => {
    if (event.type === 'user/message' && event.data?.source?.kind === 'user') {
      void numbers.then(({ledger}) => ledger.visit(session.header)).catch(() => ctx.logger?.warn('会话编号未保存，稍后重新同步'))
    }
    // 只观察新一轮开始，不监听历史回放，也不改变会话本身。
    if (event.type !== 'turn/start') return
    void ready.then(service => service.onSessionEvent(session, event)).catch(() => { ctx.logger?.warn('自动纳入暂未保存，请检查关注存储') })
  })
  let stopped = false
  let stopWatching: (() => Promise<void>) | undefined
  void ready.then(service => {
    if (!stopped) stopWatching = watchArchived(service, () => { ctx.logger?.warn('归档自动取消关注暂未保存，将在下次同步重试') })
  }).catch(() => { /* 初始化错误由 ready 统一记录。 */ })
  ctx.effect(() => async () => {
    stopped = true
    await stopWatching?.()
    try { await (await numbers).close() } catch { /* 独立编号存储不可用不影响原有数据。 */ }
    try { await (await modelRecords).close() } catch { /* 初始化失败已记录。 */ }
    try { await (await marks).close() } catch { /* 继续释放其余存储 */ }
    try { await (await recent).close() } catch { /* 独立存储不可用时继续释放其余服务。 */ }
    try { await (await openedGroupOrder).close() } catch { /* 分组顺序初始化失败，不覆盖其他数据。 */ }
    try { await (await openedSummaries).close() } catch { /* 初始化失败已记录。 */ }
    try { await (await openedIdeas).close() } catch { /* 独立随记库初始化失败，不覆盖原数据。 */ }
    try { await (await opened).close() } catch { /* 已记录初始化失败，不覆盖原有数据。 */ }
  })
  // 工具和提示服务是可选能力；缺少时不阻断已有工作台。子 fiber 卸载时先注销工具，再关闭随记域。
  ctx.inject(['tools'], (toolCtx: any) => {
    toolCtx.effect(() => toolCtx.get('tools').register(createIdeaCaptureTool(ideasReady)), 'task-workbench: save-idea tool')
    toolCtx.inject(['systemPrompt'], (promptCtx: any) => {
      promptCtx.effect(() => promptCtx.get('systemPrompt').section({ name: 'plugin:task-workbench-ideas', order: 500, text: IDEA_CAPTURE_GUIDANCE }), 'task-workbench: idea guidance')
      promptCtx.inject(['sessionTitle'], (titleCtx: any) => {
        titleCtx.effect(() => titleCtx.get('systemPrompt').section({
          name: 'plugin:task-workbench-sidechat-knowledge',
          order: 501,
          text: ({ agent }: { agent?: { session?: { header: { origin?: string; parentSession?: string } } } }) => {
            const session = agent?.session
            const header = session?.header
            if (!session || header?.origin !== 'subagent' || !header.parentSession) return ''
            const title = titleCtx.get('sessionTitle').get(session)
            if (title?.source.kind !== 'user' || !isSidechat(header.origin, header.parentSession, title.title)) return ''
            return '当前是侧聊。按现有流程调用 workbench_submit_knowledge 提交知识草稿时，在 tags 中保留一项「来自侧聊」（已有则不重复，标签总数最多 20 项）。这只是来源标识，继续等待用户在知识库确认入库。'
          },
        }), 'task-workbench: sidechat knowledge guidance')
      })
    })
  })
}
