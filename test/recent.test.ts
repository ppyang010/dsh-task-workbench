import test from 'node:test'
import assert from 'node:assert/strict'
import { openRecent } from '../src/host/recent.ts'
import { BoardController } from '../src/client/controller.ts'
import { createRuntime } from '../src/client/runtime.ts'
import { initialState, type RecentState } from '../src/shared/model.ts'

function setup() {
  let state: RecentState = { visits: [], collapsed: false }, writes = 0, clock = 100
  const archived: string[] = []
  const open = () => openRecent({ open: async () => ({ global: { get: () => state, set: async next => { writes++; state = next } }, close: async () => {} }) }, () => archived, () => ++clock)
  return { open, archived, state: () => state, writes: () => writes }
}

test('重复打开去重，重启时恢复原有顺序、时间与折叠状态', async () => {
  const fixture = setup(), store = await fixture.open()
  await Promise.all([...'abcdb'].map(id => store.run({ type: 'visit', id })))
  await store.run({ type: 'collapse', collapsed: true })
  await store.close()
  const next = await fixture.open()
  assert.deepEqual(await next.run({ type: 'visit', id: 'a', initial: true }), { collapsed: true, visits: [{id:'b', at:106}, {id:'d', at:105}, {id:'c', at:104}, {id:'a', at:102}] })
  fixture.archived.push('d')
  await next.run({ type: 'read' })
  fixture.archived.length = 0
  assert.deepEqual((await next.run({ type: 'read' })).visits.map(x => x.id), ['b','c','a'])
  assert.equal(fixture.writes(), 7)
  assert.throws(() => next.run({ type: 'visit', id: '', title: '不应保存' }))
  await next.close()
})

test('移除只删除指定记录，保持顺序并补位，移到六条自动结束展开', async () => {
  const fixture = setup(), store = await fixture.open()
  for (const id of 'abcdefgh') await store.run({ type: 'visit', id })
  await store.run({ type: 'expand', expanded: true })
  const before = fixture.state().visits
  const result = await store.run({ type: 'remove', id: 'f' })
  assert.deepEqual(result.visits, before.filter(item => item.id !== 'f'))
  assert.deepEqual(result.visits.slice(0, 6).map(item => item.id), [...'hgedcb'])
  assert.ok(result.expandedUntil)
  assert.equal((await store.run({ type: 'remove', id: 'g' })).expandedUntil, undefined)
  const count = fixture.writes()
  await store.run({ type: 'remove', id: 'g' })
  assert.equal(fixture.writes(), count)
  assert.throws(() => store.run({ type: 'remove', id: '' }))
  await store.close()
})

test('移除最后一条后重启保持空列表，主动再次打开才重新计入', async () => {
  const fixture = setup(), store = await fixture.open()
  await store.run({ type: 'visit', id: 'a' })
  await store.run({ type: 'remove', id: 'a' })
  await store.close()
  const next = await fixture.open()
  assert.deepEqual((await next.run({ type: 'visit', id: 'a', initial: true })).visits, [])
  assert.deepEqual((await next.run({ type: 'visit', id: 'a' })).visits.map(item => item.id), ['a'])
  await next.close()
})

test('面板卸载后宿主按最后一次活动计时，访问、读取不续时，重启保留原期限', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000000 })
  let data: RecentState = { collapsed: false, visits: [...'abcdefg'].map(id => ({ id, at: 1 })) }
  const open = () => openRecent({ open: async () => ({global:{get:()=>data, set:async value=>{data=value}},close:async()=>{}}) }, () => [])
  const store = await open()
  await store.run({type:'expand',expanded:true})
  assert.equal(data.expandedUntil,1300000)
  t.mock.timers.tick(120000)
  await store.run({type:'activity'})
  assert.equal(data.expandedUntil,1420000)
  t.mock.timers.tick(180000)
  await store.run({type:'visit',id:'b'})
  await store.close()
  const reopened = await open()
  assert.equal(data.expandedUntil,1420000)
  t.mock.timers.tick(119999)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(data.expandedUntil,1420000)
  t.mock.timers.tick(1)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(data.expandedUntil,undefined)
  assert.equal(data.collapsed,false)
  await reopened.close()
})

test('永不收起、修改时长、休眠后读取和手动收起优先级', async () => {
  let clock = 1000
  let data: RecentState = { collapsed: false, visits: [...'abcdefg'].map(id => ({id,at:1})) }
  const store = await openRecent({open:async()=>({global:{get:()=>data,set:async v=>{data=v}},close:async()=>{}})},()=>[],()=>clock)
  assert.throws(()=>store.run({type:'duration',minutes:2}))
  await store.run({type:'duration',minutes:0})
  await store.run({type:'expand',expanded:true})
  clock+=86400000
  assert.equal((await store.run({type:'read'})).expandedUntil,0)
  for (const minutes of [1,3,5,10,30]) {
    await store.run({type:'duration',minutes})
    assert.equal(data.expandedUntil,clock+minutes*60000)
  }
  clock+=2000000
  assert.equal((await store.run({type:'activity'})).expandedUntil,undefined)
  await store.run({type:'expand',expanded:true})
  await store.run({type:'collapse',collapsed:true})
  await store.run({type:'activity'})
  assert.equal(data.collapsed,true)
  assert.equal(data.expandedUntil,undefined)
  await store.run({type:'collapse',collapsed:false})
  assert.equal(data.expandedUntil,undefined)
  await store.close()
})

test('旧版三条记录可续写，最多保留三十条不同会话', async () => {
  const fixture = setup(), store = await fixture.open()
  fixture.state().visits = ['a','b','c'].map((id,i) => ({ id, at: 10-i }))
  assert.deepEqual((await store.run({type:'visit', id:'d'})).visits.map(v=>v.id), ['d','a','b','c'])
  for (let i=1; i<=31; i++) await store.run({type:'visit',id:String(i)})
  const result = await store.run({type:'visit',id:'3'})
  assert.equal(result.visits.length,30)
  assert.deepEqual(result.visits.slice(0,2).map(v=>v.id),['3','31'])
  assert.equal(result.visits.at(-1)?.id,'2')
  await store.close()
})

test('主会话切换跨工作区记录，后台更新、子代理、打开面板与断线重连不重排', async () => {
  const fixture = setup(), store = await fixture.open()
  function source<T>(value: T) {
    const listeners = new Set<() => void>()
    return { getSnapshot: () => value, subscribe(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn) }, set(next: T) { value = next; listeners.forEach(fn => fn()) } }
  }
  const selection = source({sessionId:'a'}), panelInfo = source<{activePanelId:string|null}>({activePanelId:null}), state = source('connected')
  const sessionStatus = source(new Map()), list = source({phase:'ready', items:[{workspaceId:'1',sessionIds:['a']},{workspaceId:'2',sessionIds:['b']}], archivedSessionIds:fixture.archived})
  const ctx: Record<string,unknown> = { uiWorkspace: { selection }, layout: { panelInfo }, connection:{state}, workspaces:{list}, uiSession:{sessionStatus}, sessions:{list:source({phase:'ready',byId:{a:{id:'a'},b:{id:'b'},c:{id:'c',origin:'subagent'}}})} }
  const controller = new BoardController({ call: async (_channel, endpoint, payload: any) => ({ok:true,value:{ok:true,value:endpoint.endsWith('/recent') ? await store.run(payload.args.request) : initialState()}}) }, createRuntime({get:n=>ctx[n]}))
  const stop = controller.start(), tick = () => new Promise(resolve => setImmediate(resolve))
  try {
    await tick(); selection.set({sessionId:'b'}); sessionStatus.set(new Map([['a',{running:true}]])); state.set('offline'); state.set('connected'); await tick()
    assert.equal(fixture.writes(),2)
    panelInfo.set({activePanelId:'workbench'}); selection.set({sessionId:'a'}); await tick(); assert.equal(fixture.writes(),2)
    panelInfo.set({activePanelId:null}); selection.set({sessionId:'c'}); await tick()
    assert.deepEqual(controller.getSnapshot().recent?.visits.map(v=>v.id),['a','b'])
    fixture.archived.push('a'); list.set({...list.getSnapshot()}); await tick()
    assert.deepEqual(fixture.state().visits.map(v=>v.id),['b'])
  } finally { stop(); await store.close() }
})
