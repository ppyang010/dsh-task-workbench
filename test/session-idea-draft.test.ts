import assert from 'node:assert/strict'
import test from 'node:test'
import { generateSessionIdeaDraft } from '../src/host/session-idea-draft.ts'

const route = { provider: 'fixture', model: 'summary-model' }
const userMessage = (text: string, kind = 'user') => ({ type: 'user/message', data: { source: { kind }, content: [{ type: 'text', text }] } })

test('点子摘要只使用指定会话的可见文字，省略继承记录和非对话事件', async () => {
  const draft = await generateSessionIdeaDraft({
    currentSelection: () => route,
    readSession: async id => {
      assert.equal(id, 'fixture-session')
      return { inheritedEventCount: 1, events: [
        userMessage('继承的文字'), userMessage('后台注入', 'plugin:fixture'), userMessage('当前问题'),
        { type: 'tool/result', data: { content: [{ type: 'text', text: '工具结果' }] } },
        { type: 'assistant/message', data: { message: { role: 'assistant', content: [
          { type: 'reasoning', text: '隐藏思考' }, { type: 'text', text: '当前回答' },
        ] } } },
      ] }
    },
    async *stream(request) {
      const text = request.messages[0].content[0].text
      assert.equal(request.model, route.model)
      assert.match(text!, /当前问题.*当前回答/)
      assert.doesNotMatch(text!, /继承的文字|后台注入|工具结果|隐藏思考/)
      yield { type: 'text-delta', index: 0, text: '# 标题\n摘要' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: '# 标题\n摘要' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }, 'fixture-session', new AbortController().signal)
  assert.deepEqual(draft, { title: '标题', content: '摘要', partial: false })
})

test('长记录标记摘要范围，模型中途失败和取消返回可理解的错误', async () => {
  const services = {
    currentSelection: () => route,
    readSession: async () => ({ events: [userMessage('旧消息'), userMessage('长'.repeat(45_000) + '最新结论')] }),
    async *stream(request: { messages: Array<{ content: Array<{ text?: string }> }> }) {
      const data = JSON.parse(request.messages[0].content[0].text!)
      assert.equal(data.部分对话, true)
      assert.equal(data.对话.length, 1)
      assert.ok(data.对话[0].text.length <= 36_000 && data.对话[0].text.endsWith('最新结论'))
      yield { type: 'text-delta', index: 0, text: '标题\n半句' }
      yield { type: 'finish', reason: { kind: 'error' } }
    },
  }
  await assert.rejects(generateSessionIdeaDraft(services, 'fixture', new AbortController().signal), /未完整/)
  const aborted = { ...services, readSession: async () => { throw new Error('取消后仍读取了历史') } }
  await assert.rejects(generateSessionIdeaDraft(aborted, 'fixture', AbortSignal.abort()), /已取消/)
})
