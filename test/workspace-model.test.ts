import test from 'node:test'
import assert from 'node:assert/strict'
import { installWorkspaceModels, openModelRecords } from '../src/host/workspace-model.ts'
import { WorkbenchService } from '../src/host/service.ts'
import { WatchStore } from '../src/host/store.ts'
import { initialState, type ModelSelection } from '../src/shared/model.ts'

const alpha = { provider: 'demo', model: 'alpha', reasoningEffort: 'high' }
const beta = { provider: 'demo', model: 'beta' }
const globalModel = { provider: 'global', model: 'base' }

test('工作区选择按 ID 隔离，重载后保留，失效选择不能覆盖旧值，清除不需要提供方在线', async () => {
  let state = initialState()
  const medium = { get: () => state, set: async (s: typeof state) => { state = s } }
  const service = new WorkbenchService(new WatchStore(medium), {
    sessionQuery: { listSessions: async () => [] },
    workspaceRegistry: { archivedSessionIds: [], list: () => ['a', 'b'].map(id => ({ id, sessionIds: [] })) },
    validateDefaultModel: async s => { if (s.provider !== 'demo') throw Error('模型下线') },
  })
  const save = (workspaceId: string, selection: ModelSelection | null) => service.mutate({ type: 'workspaceModel', workspaceId, selection })
  await Promise.all([save('a', alpha), save('b', beta)])
  await assert.rejects(save('x', beta), /工作区/)
  await assert.rejects(save('a', globalModel), /下线/)
  assert.deepEqual(new WatchStore(medium).workspaceModel('a'), alpha)
  await save('a', null)
  assert.equal(new WatchStore(medium).workspaceModel('a'), undefined)
  assert.deepEqual(new WatchStore(medium).workspaceModel('b'), beta)
  assert.deepEqual(state.settings, initialState().settings)
  await save('b', null)
  assert.equal(state.workspaceModels, undefined)
})

function fixture() {
  const events: { type: string; seq: number }[] = []
  const choices: ModelSelection[] = []
  const session = { header: { cwd: 'demo', origin: '' }, get seq() { return events.length }, readEvents: async () => [...events] }
  const agent = { session, model: { select(s: ModelSelection) { events.push({ type: 'model/selection', seq: events.length }); choices.push(s) } } }
  const controller = { async create(_request: { workspaceId?: string; model?: string }) { return { sessionId: 'demo' } } }
  const original = controller.create
  const selections = new Map<string, ModelSelection>([['a', alpha]])
  const records = new Map<string, number>()
  const deps = { getAgent: () => agent, workspace: () => 'a', selection: (id: string) => selections.get(id), global: () => globalModel,
    records: { get: (id: string) => records.get(id), set: async (id: string, seq: number) => { records.set(id, seq) } },
    validate: async () => {}, warn() {} }
  const dispose = installWorkspaceModels(controller, deps)
  return { events, choices, session, controller, original, selections, deps, dispose, agent }
}

test('无配置时使用宿主，复用空白页更新自动模型，清除后回退全局，卸载还原入口', async () => {
  const f = fixture()
  await f.controller.create({ workspaceId: 'other' })
  await f.controller.create({})
  f.selections.set('a', beta)
  await f.controller.create({ workspaceId: 'a' })
  f.selections.clear()
  await f.controller.create({ workspaceId: 'a' })
  assert.deepEqual(f.choices, [alpha, beta, globalModel])
  f.dispose()
  assert.equal(f.controller.create, f.original)
})

test('保护显式模型、已开始对话、侧聊、子代理及手动选择', async () => {
  for (const type of ['turn/start', 'user/message', 'model/selection', 'request/header']) {
    const f = fixture()
    f.events.push({ type, seq: 0 })
    await f.controller.create({})
    assert.deepEqual(f.choices, [])
  }
  const f = fixture()
  await f.controller.create({ model: 'manual' })
  for (const origin of ['subagent', 'side']) { f.session.header.origin = origin; await f.controller.create({}) }
  assert.deepEqual(f.choices, [])
})

test('不可用模型保留全局，校验期间选型、卸载或更改设置都不被迟到结果覆盖', async () => {
  for (const action of ['fail', 'dispose', 'manual', 'settings']) {
    const f = fixture()
    f.deps.validate = async () => {
      if (action === 'fail') throw Error('离线')
      if (action === 'dispose') f.dispose()
      if (action === 'manual') f.agent.model.select(beta)
      if (action === 'settings') f.selections.clear()
    }
    assert.deepEqual(await f.controller.create({}), { sessionId: 'demo' })
    assert.deepEqual(f.choices, action === 'manual' ? [beta] : [])
  }
})

test('自动选择记录跨重启仅读写会话标识和序号', async () => {
  let rows: unknown = []
  const facility = { open: async () => ({ global: { get: () => rows, set: async (v: unknown) => { rows = v } }, close: async () => {} }) }
  const first = await openModelRecords(facility)
  await Promise.all([first.set('session-a', 2), first.set('session-b', 4), first.set('session-a', 5)])
  await first.close()
  const next = await openModelRecords(facility)
  assert.equal(next.get('session-a'), 5)
  assert.equal(next.get('session-b'), 4)
  await next.close()
})
