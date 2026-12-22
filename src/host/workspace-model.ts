import { z } from 'zod'
import { sessionIdSchema, type ModelSelection } from '../shared/model.ts'

// 跨重启识别空白页上最后一次自动选择。只保留会话 ID 和事件序号，不记录模型、路径或正文。
const records = z.array(z.object({ id: sessionIdSchema, seq: z.int().nonnegative() })).max(1024)
interface Facility {
  open(spec: unknown): Promise<{ global: { get(): unknown; set(value: z.infer<typeof records>): Promise<void> }; close(): Promise<void> }>
}
export async function openModelRecords(facility: Facility) {
  const domain = await facility.open({ name: 'ppyang010_task_workbench_model_records', version: 1, layout: 'single', tables: {}, global: { schema: records, initial: [] } })
  const saved = records.safeParse(domain.global.get())
  if (!saved.success) { await domain.close(); throw saved.error }
  const entries = new Map(saved.data.map(item => [item.id, item.seq]))
  let tail = Promise.resolve(), closed = false
  return {
    get: (id: string) => entries.get(id),
    set(id: string, seq: number) {
      if (closed) return Promise.resolve()
      entries.delete(id)
      entries.set(id, seq)
      if (entries.size > 1024) entries.delete(entries.keys().next().value!)
      const job = tail.then(() => domain.global.set(Array.from(entries, ([id, seq]) => ({ id, seq }))))
      tail = job.catch(() => undefined)
      return job
    },
    async close() { closed = true; await tail; await domain.close() },
  }
}

type Request = { workspaceId?: string; sessionId?: string; model?: string }
interface Controller { create(request: Request): Promise<{ sessionId: string }> }
interface Agent {
  session: {
    header: { cwd?: string; origin?: string; parentSession?: string; isSeeded?: boolean; delegationDepth?: number }
    seq: number
    readEvents(): Promise<readonly { type: string; seq: number }[]>
  }
  model: { select(selection: ModelSelection): void }
}
interface Dependencies {
  getAgent(id: string): Agent | undefined
  workspace(path: string): string | undefined
  selection(id: string): ModelSelection | undefined
  global(): ModelSelection
  validate(selection: ModelSelection, workspaceId: string): Promise<void>
  records: Pick<Awaited<ReturnType<typeof openModelRecords>>, 'get' | 'set'>
  warn(): void
}

/** 原生新建入口会复用未开始的空白页。只在创建请求返回前设置本会话，不经过全局保存接口。 */
export function installWorkspaceModels(controller: Controller, deps: Dependencies) {
  const original = controller.create
  if (typeof original !== 'function') throw new Error('缺少新建会话接口')
  const descriptor = Object.getOwnPropertyDescriptor(controller, 'create')
  let active = true
  async function apply(id: string, request: Request) {
    if (request.model) return
    const agent = deps.getAgent(id)
    if (!agent) return
    const { session } = agent
    const { cwd, parentSession, origin, isSeeded, delegationDepth } = session.header
    if (!cwd || parentSession || isSeeded || delegationDepth || origin === 'side' || origin === 'subagent') return
    const workspaceId = request.workspaceId ?? deps.workspace(cwd)
    if (!workspaceId) return
    const selection = deps.selection(workspaceId)
    const previous = deps.records.get(id)
    if (!selection && previous === undefined) return
    // 只读空白页的初始化事件。遇到已有用户输入、手动选择或异常长的历史时保留原状。
    const seq = session.seq
    if (seq > 256) return
    const events = await session.readEvents()
    if (events.some(e => e.type === 'turn/start' || e.type === 'user/message' || e.type === 'request/header')) return
    const last = events.findLast(e => e.type === 'model/selection')
    if (last?.seq !== previous) return
    let target = selection
    if (selection) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([deps.validate(selection, workspaceId), new Promise<never>((_, reject) => { timer = setTimeout(reject, 2500) })])
      } catch { target = undefined; deps.warn() }
      finally { clearTimeout(timer) }
    }
    if (!active || session.seq !== seq || deps.getAgent(id) !== agent || JSON.stringify(deps.selection(workspaceId)) !== JSON.stringify(selection)) return
    if (!target && previous === undefined) return
    agent.model.select(target ?? deps.global())
    if (session.seq === seq + 1) await deps.records.set(id, seq)
  }
  const create = async function (this: Controller, request: Request) {
    const result = await original.call(this, request)
    if (active) try { await apply(result.sessionId, request) } catch { deps.warn() }
    return result
  }
  Object.defineProperty(controller, 'create', { configurable: true, writable: true, value: create })
  return () => {
    active = false
    if (Object.getOwnPropertyDescriptor(controller, 'create')?.value !== create) return
    if (descriptor) Object.defineProperty(controller, 'create', descriptor)
    else Reflect.deleteProperty(controller, 'create')
  }
}
