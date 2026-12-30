import test from 'node:test'
import assert from 'node:assert/strict'
import { createReferenceDraft, registerReferenceMenu } from '../src/client/reference-draft.tsx'

function fixture(result = 'applied', id = 'new') {
  const calls: unknown[] = []
  const services: Record<string, unknown> = {
    sessions: {
      list: { getSnapshot: () => ({ phase: 'ready', byId: { old: { title: '旧会话' }, current: {} } }) },
      create: async (options: unknown) => { calls.push(options); return { ok: true, value: { sessionId: id } } },
      using: async (sessionId: string, _: unknown, run: Function) => run({ binding: { sessionId } }),
    },
    workspaces: { list: { getSnapshot: () => ({ phase: 'ready', items: [{workspaceId:'other',sessionIds:['current']},{workspaceId:'original',sessionIds:['old']}], archivedSessionIds:[] }) } },
    conversation: { input: { requestDraftInitialization(binding: unknown, options: unknown) { calls.push(binding, options); return result } } },
    uiWorkspace: {openSession: (target: string) => calls.push(target)},
    contextMenus: {notify: () => calls.push('提示')},
  }
  return { create: createReferenceDraft({get: key => services[key]}), calls }
}

test('右键选择非当前会话，重复点击只创建一个同工作区草稿', async () => {
  const {create,calls} = fixture()
  let action!: () => Promise<void>
  registerReferenceMenu({register: (item: any) => { action = item.resolve({sessionId:'old'})[0].run }}, 'session', create)
  await Promise.all([action(), action()])
  assert.deepEqual(calls,[{workspaceId:'original'},{sessionId:'new'},{prompt:'旧会话\nold',whenDraftExists:'keep'},'new'])
})
test('宿主保留已有输入、返回旧 ID 或工作区缺失时不写入旧对话', async () => {
  const busy = fixture('preserved'); await busy.create({sessionId:'old'}); assert.equal(busy.calls.at(-1),'提示'); assert.ok(!busy.calls.includes('new'))
  const reused = fixture('applied','current'); await reused.create({sessionId:'old'}); assert.deepEqual(reused.calls,[{workspaceId:'original'},'提示'])
  const missing = fixture(); await missing.create({sessionId:'missing'}); assert.deepEqual(missing.calls,['提示'])
})
