import assert from 'node:assert/strict'
import test from 'node:test'
import { createIdeaConversation } from '../src/client/idea-conversation.ts'
import { IdeasStore } from '../src/host/ideas-store.ts'
import { initialIdeasState } from '../src/shared/ideas.ts'

const ideaId = crypto.randomUUID()

test('点子提交选择原生工作区，发送重试共用对话和请求编号，关联重试跳过发送', async () => {
  let data = initialIdeasState()
  const store = new IdeasStore({ get: () => data, set: async next => { data = next } })
  await store.command({ type: 'createIdea', id: ideaId, value: { title: '测试点子', content: '原正文', kind: 'spark', tags: [], folderIds: [], sessionIds: ['source'] } })
  const creates: unknown[] = []
  const prompts: unknown[][] = []
  const opens: string[] = []
  let failLink = true
  const getSnapshot = () => ({ data: store.snapshot(), loaded: true, loading: false, saving: false })
  const catalog = { phase: 'ready', items: [{ workspaceId: 'one', title: '工作区一', sessionIds: [] }, { workspaceId: 'two', title: '工作区二', sessionIds: ['current'] }] }
  const services: Record<string, unknown> = {
    workspaces: { list: { getSnapshot: () => catalog } },
    uiWorkspace: { selection: { getSnapshot: () => ({ sessionId: 'current' }) }, openSession: (id: string) => { opens.push(id) } },
    sessions: {
      create: async (options: unknown) => { creates.push(options); return { ok: true, value: { sessionId: 'new-session' } } },
      using: async (id: string, options: unknown, operation: (ref: unknown) => Promise<unknown>) => {
        assert.equal(id, 'new-session')
        assert.deepEqual(options, { source: 'workspaceOperation' })
        return operation({ binding: { session: { prompt: async (...args: unknown[]) => {
          prompts.push(args)
          return prompts.length === 1 ? { ok: false, error: { message: '模拟发送失败' } } : { ok: true, value: { accepted: true } }
        } } } })
      },
    },
  }
  const conversation = createIdeaConversation({ get: key => services[key] }, {
    subscribe: () => () => {}, getSnapshot, clearError: () => {}, refresh: async () => {},
    command: async command => { if (failLink) return false; await store.command(command); return true },
  })
  assert.equal(conversation.workspaces().current, 'two')
  assert.deepEqual(creates, [])
  await assert.rejects(conversation.submit(ideaId, 'one', '我确认过的消息'), /模拟发送失败/)
  assert.equal(conversation.get(ideaId)?.sessionId, 'new-session')
  assert.deepEqual(store.snapshot().ideas[0].sessionIds, ['source'])
  await assert.rejects(conversation.submit(ideaId, 'two', '重试时输入已锁定'), /关联尚未保存/)
  assert.deepEqual(creates, [{ workspaceId: 'one' }])
  assert.deepEqual(prompts[0], prompts[1])
  assert.deepEqual(prompts[0].slice(0, 3), [[{ type: 'text', text: '我确认过的消息' }], 'queue', undefined])
  assert.equal(typeof prompts[0][3], 'string')
  failLink = false
  await conversation.submit(ideaId, 'one', '无须再次发送')
  assert.equal(prompts.length, 2)
  assert.deepEqual(opens, ['new-session'])
  assert.equal(conversation.get(ideaId), undefined)
  await store.command({ type: 'linkSession', id: ideaId, sessionId: 'new-session' })
  const [idea] = store.snapshot().ideas
  assert.deepEqual(idea.sessionIds, ['source', 'new-session'])
  assert.equal(idea.content, '原正文')
  assert.equal(idea.version, 2)
})
