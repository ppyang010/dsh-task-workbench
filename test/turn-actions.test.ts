import test from 'node:test'
import assert from 'node:assert/strict'
import { openTurnMarks } from '../src/host/turn-marks.ts'
import { turnText } from '../src/host/outline.ts'
import { answerPreview, matchTurn, turnRequest } from '../src/shared/outline.ts'
import { turnIdea, TurnActions } from '../src/client/turn-actions.ts'
import { IdeasController } from '../src/client/ideas-controller.ts'

test('回答预览简化 Markdown，保留链接文字、轮次和代码内容', () => {
  assert.equal(answerPreview('## **检查结果**\n\n- [打开](https://example.com) `#299`'), '检查结果 打开 #299')
  assert.equal(answerPreview('```ts\nconst n = 1'), 'const n = 1')
  assert.equal(answerPreview(''), '')
  assert.equal(answerPreview('长'.repeat(500)).length, 180)
})

test('旧数据默认问答预览，切换模式跨会话共享且不被收藏改写', async () => {
  let data: unknown = {revision:3,entries:[]}
  const facility = {async open(){return {global:{get:()=>data,async set(value:unknown){ data=value }},async close(){}}}}
  const store = await openTurnMarks(facility)
  assert.equal((await store.run({type:'list',sessionId:'甲'})).mode,'preview')
  await store.run({type:'mode',sessionId:'甲',mode:'tree'})
  await store.run({type:'star',sessionId:'甲',turn:1,starred:true})
  await store.close()
  const reopened = await openTurnMarks(facility)
  assert.equal((await reopened.run({type:'list',sessionId:'乙'})).mode,'tree')
  assert.equal((await reopened.run({type:'mode',sessionId:'甲',mode:'questions'})).marks.length,1)
  assert.equal(turnRequest.safeParse({type:'mode',sessionId:'甲',mode:'invalid'}).success,false)
  await reopened.close()
})

test('井号精确定位会绕过正文同号误匹配，标题和原问题都可搜', () => {
  const row = {turn:299, seq:1, prompt:'继续', response:'见 #2'}
  for (const query of ['#299', ' ＃0299 ', '继续', '方案', '见 #2']) assert.ok(matchTurn(row, query, '旋转方案'))
  for (const query of ['#2', '#29', '#2990', '#0']) assert.ok(!matchTurn(row, query))
})

test('轮次接口拒绝无效编号、外加字段和超长标题', () => {
  const target = {sessionId:'甲',turn:1,type:'title',title:'  方案  '}
  assert.deepEqual(turnRequest.parse(target), {...target,title:'方案'})
  for (const change of [{turn:0},{turn:1.1},{sessionId:''},{title:'a\nb'},{title:'字'.repeat(121)},{extra:true}]) {
    assert.equal(turnRequest.safeParse({...target,...change}).success,false)
  }
})

test('按会话隔离星标和标题，写入失败保留原值，清空后不留记录', async () => {
  let data: unknown = {revision:0, entries:[]}, fail = false
  const facility = {async open() { return { global:{get:()=>data, async set(value:unknown){ if (fail) throw Error('写入失败'); data = value }}, async close(){} } }}
  const store = await openTurnMarks(facility)
  const id = {sessionId:'甲',turn:299}
  await Promise.all([store.run({...id,type:'star',starred:true}), store.run({...id,type:'title',title:'旋转方案'})])
  assert.deepEqual((await store.run({type:'list',sessionId:'乙'})).marks, [])
  fail = true
  await assert.rejects(store.run({...id,type:'star',starred:false}))
  fail = false
  await store.close()
  const reopened = await openTurnMarks(facility)
  assert.deepEqual((await reopened.run({type:'list',sessionId:'甲'})).marks,[{turn:299,title:'旋转方案',starred:true}])
  await reopened.run({...id,type:'title',title:''})
  assert.deepEqual((await reopened.run({...id,type:'star',starred:false})).marks,[])
  await reopened.close()
})

test('按轮提取提问、追问和最后回答，不包含内部推理、进度和其他轮次', () => {
  const user = (text:string) => ({seq:2,type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text}]}})
  const answer = (text:string) => ({seq:3,type:'assistant/message',data:{message:{role:'assistant',content:[{type:'reasoning',text:'内部'},{type:'text',text}]}}})
  const history = {inheritedEventCount:2, events:[{seq:0,type:'turn/start',data:{turn:2}},user('继承'),{seq:1,type:'turn/start',data:{turn:2}},user('提问'),answer('进度'),user('追问'),answer('答案'),{seq:4,type:'turn/end',data:{}},answer('其他')]}
  const body = turnText(history,2)
  assert.deepEqual(body,{prompt:'提问\n\n追问',response:'答案'})
  assert.throws(()=>turnText(history,1))
  const idea = turnIdea('甲',2,'方案',body)
  assert.equal(idea.title,'#2 方案')
  assert.deepEqual(idea.sessionIds,['甲'])
  assert.equal(idea.content,'## 我的提问\n\n提问\n\n追问\n\n## AI 回答\n\n答案')
  assert.throws(()=>turnIdea('甲',2,'',{...body,response:'长'.repeat(40000)}), /未保存/)
})

test('旧标记响应晚到不能撤销新收藏', async () => {
  let resolve!: (reply:unknown)=>void
  const pending = new Promise(r=>{resolve=r})
  const reply = (revision:number) => ({ok:true,value:{ok:true,value:{revision,marks:revision ? [{turn:1,title:'',starred:true}] : []}}})
  let first = true
  const rpc = {async call(){ if(first){first=false;return pending} return reply(1) }}
  const actions = new TurnActions(rpc,new IdeasController(rpc))
  const read = actions.update({type:'list',sessionId:'甲'})
  await actions.update({type:'star',sessionId:'甲',turn:1,starred:true})
  resolve(reply(0)); await read
  assert.equal(actions.snapshot('甲').get(1)?.starred,true)
  assert.equal(actions.snapshot('乙').size,0)
})
