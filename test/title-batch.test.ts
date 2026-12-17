import assert from 'node:assert/strict'
import test from 'node:test'
import { WatchStore } from '../src/host/store.ts'
import { WorkbenchService } from '../src/host/service.ts'
import { initialState, stateSchema, commandSchema, type BoardState, type ClientState } from '../src/shared/model.ts'
import { BoardController } from '../src/client/controller.ts'
import { deriveSessions } from '../src/client/runtime.ts'
import { titleRows } from '../src/client/ui/TitleBatch.tsx'

async function fixture() {
  let data = initialState()
  const medium = { get: () => data, set: async (value: BoardState) => { data = value } }
  const store = new WatchStore(medium)
  const names = { a: '原名', b: '另一个' }
  const archive: string[] = []
  const title = { kind: 'fallback' }
  const service = new WorkbenchService(store, { sessionQuery: {
    listSessions: async () => Object.keys(names).map(id => ({ header: { id } })),
    readTitle: async () => ({ title: names.a, source: title }),
  }, workspaceRegistry: { archivedSessionIds: archive } })
  await service.mutate({ type: 'add', columnId: 'focus', sessionIds: ['a', 'b'] })
  const writes: string[] = []
  const controller = new BoardController({ call: async (_channel, endpoint, payload: any) => {
    const req = payload.args.request
    const value = endpoint.endsWith('/read') ? service.read() : endpoint.endsWith('/allowDirectTitle') ? await service.allowDirectTitle(req.sessionId, req.original, req.trigger) : await service.mutate(req)
    return { ok: true, value: { ok: true, value } }
  } }, {
    snapshot: () => deriveSessions({ phase: 'ready', byId: { a: { id: 'a', title: names.a, running: false }, b: { id: 'b', title: names.b, running: false } } }, { phase: 'ready', items: [], archivedSessionIds: archive }, new Map(), true),
    subscribe: () => () => {}, refresh: async () => {}, open: async () => {}, rename: async (id, value) => { writes.push(id); names[id as keyof typeof names] = value; title.kind = 'user' },
  })
  const stop = controller.start()
  await controller.refresh()
  const enable = () => controller.command({ type: 'titleOptions', value: { focus: true, completed: true, direct: true } })
  return { service, names, title, writes, controller, archive, enable, medium, stop }
}
test('旧版数据默认不启用自动改名，非法开关被拒绝', () => {
  assert.equal(stateSchema.parse(initialState()).titleOptions, undefined)
  assert.ok(!commandSchema.safeParse({ type: 'titleOptions', value: { focus: 1, completed: true, direct: true } }).success)
})
test('仅对启用且所属分类一致的系统标题开放直接应用', async t => {
  const x = await fixture(); t.after(x.stop)
  const allowed = () => x.service.allowDirectTitle('a', '原名', 'focus')
  assert.equal(await allowed(), false); await x.enable(); assert.equal(await allowed(), true)
  for (const kind of ['user', 'unknown', '']) { x.title.kind = kind; assert.equal(await allowed(), false) }
  x.title.kind = 'provider'; assert.equal(await allowed(), true)
  assert.equal(await x.service.allowDirectTitle('a', '已过时', 'focus'), false)
  await x.controller.command({ type: 'move', sessionId: 'a', columnId: 'completed' })
  assert.equal(await allowed(), false); assert.equal(await x.service.allowDirectTitle('a', '原名', 'completed'), true)
  x.archive.push('a'); assert.equal(await x.service.allowDirectTitle('a', '原名', 'completed'), false)
})
test('直接应用后再次触发保护，重启后保留撤销，撤销不重复生成', async t => {
  const x = await fixture(); t.after(x.stop); await x.enable()
  assert.equal(await x.controller.renameSession('a', '新名', '原名', { trigger: 'focus' }), true)
  assert.equal(await x.controller.renameSession('a', '覆盖', '新名', { trigger: 'focus' }), false)
  assert.deepEqual(new WatchStore(x.medium).snapshot().titleHistory, [{ sessionId: 'a', applied: '新名', previous: '原名' }])
  assert.equal(await x.controller.renameSession('a', '原名', '新名', { undo: true }), true)
  assert.deepEqual(x.writes, ['a','a']); assert.deepEqual(x.service.read().titleHistory, [])
})
test('另一个窗口改名后撤销不覆盖，取消后不写入', async t => {
  const x = await fixture(); t.after(x.stop)
  await x.controller.renameSession('a', '建议', '原名'); x.names.a = '手工更新'
  assert.equal(await x.controller.renameSession('a', '原名', '建议', { undo: true }), false)
  assert.equal(await x.controller.renameSession('b', '测试', '另一个', { signal: AbortSignal.abort() }), false)
  assert.deepEqual(x.writes, ['a']); assert.equal(x.names.a, '手工更新')
})
test('批量固定 ID 去重，跳过侧聊、归档、运行中和缺失项', async t => {
  const x = await fixture(); t.after(x.stop); await x.enable()
  const state: ClientState = structuredClone(x.controller.getSnapshot())
  state.sessions[0].status = 'running'; state.sessions[1].sidechat = true
  assert.deepEqual(titleRows(state, ['a','a','b','missing'],'focus').map(r => r.checked), [false,false,false])
  assert.deepEqual(titleRows(state, ['a','b']).map(r => r.checked), [true,false])
  state.sessions[0].archived = true; assert.equal(titleRows(state, ['a'])[0].checked, false)
})
test('手动改名使旧撤销记录失效，过期删除请求保留更新后的记录', async t => {
  const x = await fixture(); t.after(x.stop)
  await x.controller.renameSession('a','第一次','原名')
  const old = x.service.read().titleHistory![0]
  await x.controller.renameSession('a','第二次','第一次')
  await x.controller.command({type:'titleHistory', record: old, remove:true})
  assert.equal(x.service.read().titleHistory?.[0].applied, '第二次')
  await x.controller.renameSession('a','手动修改'); assert.deepEqual(x.service.read().titleHistory, [])
})
