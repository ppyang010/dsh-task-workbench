import assert from 'node:assert/strict'
import test from 'node:test'
import { deriveSessions, type UiStatus } from '../src/client/runtime.ts'

function read(status: UiStatus, connected = true) {
  return deriveSessions({phase:'ready', byId:{a:{id:'a'}}}, {phase:'ready',items:[],archivedSessionIds:[]},new Map([['a',status]]),connected).sessions[0]
}
test('仅展示当前问题或工具名，不触碰正文、答案、工具入参或原始请求理由', () => {
  const pending = {kind:'question', questions:[{question:'请选择\n工作区', get detail(): never { throw Error('不可读取') }}], get reason(): never { throw Error('不可读取') }}
  assert.equal(read({ pendingInteraction:pending, running:true }).activityDetail, '请选择 工作区')
  assert.equal(read({ pendingInteraction:{kind:'approval',toolName:'文件更新'} }).activityDetail,'请求使用工具「文件更新」')
  assert.equal(read({ pendingInteraction:pending },false).activityDetail, undefined)
  assert.equal(read({ pendingInteraction:{kind:'plan-review'} }).waitingLabel,'等待方案确认')
  assert.equal(read({ pendingInteraction:{kind:'new-kind'} }).status,'waiting')
  assert.equal(read({completionUnread:true,completionFailed:true}).completionFailed,true)
  assert.equal(read({running:true,completionFailed:true}).completionFailed,undefined)
})
