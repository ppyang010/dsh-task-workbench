import test from 'node:test'
import assert from 'node:assert/strict'
import { WatchStore } from '../src/host/store.ts'
import { WorkbenchService } from '../src/host/service.ts'
import { initialState, type CardAction, type ClientState } from '../src/shared/model.ts'
import { getBoardRows } from '../src/client/ui/board-helpers.ts'

function fixture() {
  let data = initialState(), writes = 0
  const members = [...'axbylcd'].map(sessionId => ({ sessionId, workspaceId: 'xy'.includes(sessionId) ? 'w2' : 'w1' }))
  data.entries = members.map(({sessionId}) => ({ sessionId, columnId: sessionId === 'l' ? 'later' : 'focus', note: sessionId, source: 'manual', version: 1, addedAt: 1, updatedAt: 1 }))
  const medium = { get: () => data, set: async (next: typeof data) => { data = next; writes++ } }
  const service = new WorkbenchService(new WatchStore(medium), { sessionQuery: { listSessions: async () => members.map(m => ({header:{id:m.sessionId}})) }, workspaceRegistry: { archivedSessionIds: [], list: () => [{id: 'w2', sessionIds: ['x','y']}] } })
  const order = (action: CardAction, ids: string, expectedRevision = data.revision) => service.mutate({ type:'orderCards', action, sessionIds: [...ids], expectedRevision, members })
  const ids = () => data.entries.map(e => e.sessionId).join('')
  const visible = () => {
    const state: ClientState = { board: new WatchStore(medium).snapshot(), runtimeReady:true, connected:true, loading:false, saving:false, sessions:[] }
    return getBoardRows(state).map(r=>r.entry.sessionId).filter(id=>'abcd'.includes(id)).join('')
  }
  return {order, ids, visible, service, members, writes:()=>writes}
}
test('多选跨分类和工作区分别移动，逆序勾选和重复 ID 不改变相对次序', async()=>{
  const x=fixture();await x.order('top','dbybl');assert.equal(x.ids(),'bydxlac');assert.equal(x.writes(),1)
  await x.order('bottom','dby');assert.equal(x.ids(),'axcylbd');assert.equal(x.writes(),2)
  assert.ok(x.service.read().entries.every(e=>e.note===e.sessionId&&e.version===1))
})
test('单项上下移动，边界不保存，其他工作区和分类槽位不变',async()=>{
  const x=fixture();await x.order('up','a');await x.order('down','d');assert.equal(x.writes(),0)
  await x.order('down','b');assert.equal(x.ids(),'axcylbd');await x.order('up','b');assert.equal(x.ids(),'axbylcd')
})
test('重启后置顶仍在，普通卡片移到顶部不越过置顶，取消后恢复组内位置',async()=>{
  const x=fixture();await x.order('pin','db');assert.equal(x.visible(),'bdac')
  await x.order('top','cd');assert.equal(x.visible(),'dbca');await x.order('bottom','dc');assert.equal(x.visible(),'bdac')
  await x.order('unpin','bd');assert.equal(x.visible(),'abcd')
})
test('拖拽重排和跨分类保留置顶，取消关注再恢复也保留',async()=>{
  const x=fixture();await x.order('pin','c');await x.service.mutate({type:'move',sessionId:'c',columnId:'focus'});assert.equal(x.visible(),'cabd')
  await x.service.mutate({type:'move',sessionId:'c',columnId:'later'});assert.ok(x.service.read().entries.find(e=>e.sessionId==='c')?.pinned)
  await x.service.mutate({type:'unfollow',sessionId:'c'});assert.ok(x.service.read().removedEntries[0].entry.pinned)
  await x.service.mutate({type:'restore',sessionId:'c'});assert.ok(x.service.read().entries.some(e=>e.sessionId==='c'&&e.pinned&&e.columnId==='later'))
})
test('陈旧版本、异常分组或已失效选择都整批拒绝',async()=>{
  const x=fixture();await x.order('top','c');await assert.rejects(x.order('pin','a',0),/更新/)
  await assert.rejects(x.order('bottom','az'),/变更/);await assert.rejects(x.order('up','ac'),/范围/)
  x.members[1].workspaceId='w1';await assert.rejects(x.order('top','x'),/工作区/);assert.equal(x.writes(),1)
})
