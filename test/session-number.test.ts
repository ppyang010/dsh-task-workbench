import assert from 'node:assert/strict'
import test from 'node:test'
import { NumberLedger } from '../src/host/session-number.ts'
import { formatNumber, matchesNumber, splitTitle, withType } from '../src/shared/session-number.ts'
import { sessionCopyText } from '../src/client/session-copy.tsx'
import { NumberDirectory } from '../src/client/numbers.ts'
import { WatchStore } from '../src/host/store.ts'
import { initialState } from '../src/shared/model.ts'
import { matchesSession } from '../src/client/ui/board-helpers.ts'
import type { SessionView } from '../src/shared/model.ts'

function fixture() {
  let value: unknown = { ids: [], since: 0, historical: 0 }
  return { get: () => value, set: async (next: unknown) => { value = structuredClone(next) } }
}

test('历史会话预览显示预留号，分类保存后公开，手动改名仍保留，其他历史会话不受影响', async () => {
  const directory = new NumberDirectory({call: async () => ({ok:true,value:{ok:true,value:[['old',656,true],['other',655,true]]}})})
  directory.update(['old','other'].map(id => ({id, updatedAt:1} as SessionView)))
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(directory.preview('old'),656); assert.equal(directory.get('old'),undefined)
  const record = {sessionId:'old',previous:'原名',applied:'【开发】新功能'}
  const medium = fixture();await medium.set({...initialState(),titleHistory:[record]})
  const store = new WatchStore(medium)
  directory.syncHistory(store.snapshot().titleHistory!)
  assert.equal(directory.get('old'),656)
  const board = await store.command({ type:'titleHistory',record,remove:true })
  directory.syncHistory(board.titleHistory!,board.revealedNumberIds)
  assert.equal(directory.get('old'),656);assert.equal(directory.get('other'),undefined)
  directory.dispose()
})

test('首次占号按时间排列，历史续聊和已归档会话不显示，排除空白、子代理和侧聊', async () => {
  const store = fixture()
  const ledger = new NumberLedger(store)
  await ledger.initialize([{header:{id:'archived', createdAt: 15}}, {header:{id:'old', createdAt: 3}}, {header:{id:'empty'}, blank:true},
    {header:{id:'child', delegationDepth:1}}, {header:{id:'side', origin:'side'}}, {header:{id:'agent',origin:'subagent'}}], 100)
  await ledger.visit({id:'old'})
  await ledger.visit({id:'empty'})
  await ledger.visit({id:'fork',parentSession:'old'})
  const ids = ['old','archived','empty','fork','agent','side','child']
  assert.deepEqual(await ledger.read({ids}), [['old',1,true],['archived',2,true],['empty',3,false],['fork',4,false]])
  const restart = new NumberLedger(store)
  await restart.initialize([{header:{id:'old'}},{header:{id:'later'}}], 300)
  assert.deepEqual(await restart.read({ids:['old','fork','later']}), [['old',1,true],['fork',4,false],['later',5,false]])
})

test('跨工作区同时首发和重复事件最多分配一次，重启不回收，拒绝重复存档', async () => {
  const store = fixture(), ledger = new NumberLedger(store)
  await ledger.initialize([], 1)
  const ids = Array.from({length:100}, (_, i) => `workspace-${i % 5}-id-${i}`)
  await Promise.all([...ids, ...ids].map(id => ledger.visit({id})))
  assert.deepEqual(await new NumberLedger(store).read({ids}), ids.map((id, i) => [id,i+1,false]))
  await assert.rejects(ledger.read({ids: Array(501).fill('a')}))
  await store.set({ids:['x','x'],since:1,historical:0})
  assert.throws(() => new NumberLedger(store))
})

test('写入失败不发布临时号，下一条成功后仍可补发', async () => {
  const store = fixture(), ledger = new NumberLedger(store)
  await ledger.initialize([], 1)
  const set = store.set
  store.set = async () => { throw Error('disk') }
  await assert.rejects(ledger.visit({id:'a'}))
  assert.equal(ledger.has('a'),false)
  store.set = set
  await ledger.visit({id:'b'}); await ledger.visit({id:'a'})
  assert.deepEqual(await ledger.read({ids:['a','b']}), [['a',2,false],['b',1,false]])
})

test('短编号按完整数字匹配，支持分类与工作区组合搜索、复制和四位扩展', () => {
  assert.equal(formatNumber(10000), 'D10000')
  assert.equal(formatNumber(1), 'D0001')
  for (const q of ['23','0023','D0023','d23']) assert.ok(matchesNumber(23,q))
  for (const q of ['DSH-0023','dsh23']) assert.ok(!matchesNumber(23,q))
  assert.ok(!matchesNumber(123,'23'))
  const row = { id:'example', title:'【评审】订单 #1234', workspaceTitle:'exam', number:23, status:'idle' } as SessionView
  assert.ok(matchesSession(row,'exam d23 评审'))
  assert.ok(!matchesSession(row,'exam dsh23 评审'))
  assert.ok(!matchesSession(row,'DSH-0024'))
  assert.equal(sessionCopyText('id',row.title,23),'D0023 [评审] 订单 #1234\nid')
  assert.equal(sessionCopyText('id','D0023 [评审] 订单 #1234',23),'D0023 [评审] 订单 #1234\nid')
  assert.equal(sessionCopyText('id','D0023 订单',23),'D0023 订单\nid')
  assert.equal(sessionCopyText('id','D0023A 接口',23),'D0023 D0023A 接口\nid')
  assert.equal(withType(row.title,'修复'),'[修复] 订单 #1234')
  assert.equal(withType('D0656 【开发】订单 #1234','修复'),'D0656 [修复] 订单 #1234')
  assert.equal(withType('D0656 [开发] 订单 #1234','修复'),'D0656 [修复] 订单 #1234')
  assert.equal(splitTitle('D0656 [开发] 订单 #1234').type,'开发')
  assert.equal(splitTitle('[项目组] 主题').body,'[项目组] 主题')
  assert.equal(withType('D0656 【开发】订单 #1234'),'D0656 订单 #1234')
  assert.equal(splitTitle('【线上问题】订单').body,'【线上问题】订单')
})

test('首发时从空白切换至可见，批量查询分页、历史隐藏，重复更新不重新请求', async () => {
  const pages: number[] = []
  const directory = new NumberDirectory({call: async (_, endpoint, payload) => {
    assert.ok(endpoint.endsWith('/sessionNumbers'))
    const ids = (payload as {args:{request:{ids:string[]}}}).args.request.ids
    pages.push(ids.length)
    return {ok:true, value:{ok:true,value:ids.map(id => [id,Number(id)+1,id==='0'])}}
  }})
  const list = Array.from({length:502},(_,i)=>({id:String(i),blank:i===501,updatedAt:1} as SessionView))
  directory.update(list)
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(pages,[500,1]); assert.equal(directory.get('0'),undefined); assert.equal(directory.get('501'),undefined)
  list[501].blank=false; directory.update(list)
  await new Promise(resolve=>setImmediate(resolve))
  directory.update(list); assert.equal(directory.get('501'),502); assert.deepEqual(pages,[500,1,1]);directory.dispose()
})
