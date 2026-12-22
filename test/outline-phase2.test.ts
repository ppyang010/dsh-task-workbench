import test from 'node:test'
import assert from 'node:assert/strict'
import { artifacts, artifactType, batchMarkdown, dayLabel, groupsFor, dateGroup, turnClock } from '../src/shared/outline-groups.ts'
import { mergeTurns, turnRequest, type Mark } from '../src/shared/outline.ts'
import { anchorSeq, batchText, outlineText } from '../src/host/outline.ts'
import { openTurnMarks } from '../src/host/turn-marks.ts'

const rows = [1,2,3,4].map(turn=>({turn,seq:turn*3,prompt:`问题${turn}`,response:`回答${turn}`}))
const events = rows.flatMap(({turn,seq,prompt,response})=>[
  {type:'turn/start',seq,time:turn*1000,data:{turn}},
  {type:'user/message',seq:seq+1,data:{source:{kind:'user'},content:[{type:'text',text:prompt}]}},
  {type:'assistant/message',seq:seq+2,data:{message:{role:'assistant',content:[{type:'text',text:response}]}}},
])
const marks = new Map<number,Mark>([[2,{turn:2,chapter:'开发',starred:true,title:'设计',note:'不导出'}],[4,{turn:4,chapter:'开发',starred:false,title:''}]])

test('恢复阅读只请求轮次序号，排除继承记录',()=>{
  assert.equal(anchorSeq({events},2),6)
  assert.throws(()=>anchorSeq({events,inheritedEventCount:3},1),/不可用/)
})
test('章节以起始轮次为界，同名章节可以分别折叠',()=>{
  const groups = groupsFor(rows,marks,'chapter')
  assert.deepEqual([...groups.values()].map(g=>g.start),[undefined,2,2,4])
  assert.notEqual(groups.get(2)?.id,groups.get(4)?.id)
  assert.equal(groupsFor(rows,marks,'all').size,0)
})
test('预览时间补零，跨天只更新相对日期，不丢失分组标识',()=>{
  const now=new Date(2026,11,22,9,5,3), time=now.getTime()
  assert.deepEqual(turnClock(time),{day:'2026-12-22',short:'09:05',full:'2026-12-22 09:05:03'})
  assert.equal(turnClock(undefined),undefined)
  assert.equal(dateGroup(time,now).label,'12月22日 周二 · 今天')
  assert.equal(dateGroup(time,new Date(2026,11,23)).label,'12月22日 周二 · 昨天')
  assert.equal(dateGroup(time,new Date(2027,0,1)).label,'2026年12月22日 周二')
  assert.equal(dateGroup(time,now).id,dateGroup(time,new Date(2027,0,1)).id)
})
test('日期按本地日历跨年区分，缺时间不伪造日期',()=>{
  const now = new Date(2027,0,1,1)
  assert.equal(dayLabel(now.getTime(),now),'今天')
  assert.equal(dayLabel(new Date(2026,11,31,23).getTime(),now),'昨天')
  assert.equal(dayLabel(undefined,now),'日期未知')
  assert.equal(dayLabel(new Date(2026,11,30).getTime(),now),'2026年12月30日')
})
test('正式产物按轮次归属，保留预览序号，合并本地链接且排除网页',()=>{
  const result = outlineText({events:[...events,{type:'deliverables/presented',seq:90,data:{turn:1,files:[{path:'/demo/a b.png'}]}}]})
  const first = mergeTurns([{...rows[0],seq:2}],result.rows)[0]
  assert.equal(first.time,1000);assert.equal(first.seq,2)
  const files = artifacts({...first,response:'![预览](</demo/a b.png>) [安装包](./demo.tgz) [文档](https://example.com/a.pdf)'})
  assert.deepEqual(files.map(f=>artifactType(f.path)),['图片','安装包与压缩包'])
  assert.deepEqual(artifacts(result.rows[1]),[])
})
test('导出只含所选轮次，保留顺序和自定义标题，不含私有备注',()=>{
  const selected = batchText({events},[4,2])
  assert.deepEqual(selected.map(r=>r.turn),[2,4])
  const text = batchMarkdown(selected,marks)
  assert.match(text,/第 2 轮 · 设计/);assert.match(text,/回答4/);assert.doesNotMatch(text,/不导出|问题3/)
  assert.throws(()=>batchText({events,inheritedEventCount:3},[1,2]),/不可用/)
  assert.throws(()=>batchText({events},[1,9]),/不可用/)
})
test('接口校验非空选择、数量、章节和备注长度',()=>{
  for (const turns of [[],[0],new Array(501).fill(1)]) assert.ok(!turnRequest.safeParse({type:'batch',sessionId:'甲',turns}).success)
  assert.ok(!turnRequest.safeParse({type:'note',sessionId:'甲',turn:1,note:'长'.repeat(2001)}).success)
  assert.ok(!turnRequest.safeParse({type:'chapter',sessionId:'甲',turn:1,chapter:'多\n行'}).success)
})
test('旧版星标和标题与新章节备注独立，清除章节不删除轮次或备注',async()=>{
  let data:unknown={revision:1,entries:[{sessionId:'甲',turn:2,starred:true,title:'原题'}]}
  const facility={async open(){return {global:{get:()=>data,async set(value:unknown){data=value}},async close(){}}}}
  const store=await openTurnMarks(facility), id={sessionId:'甲',turn:2}
  await store.run({...id,type:'chapter',chapter:'开发'})
  await store.run({...id,type:'note',note:'备注'})
  await store.run({...id,type:'chapter',chapter:''})
  await store.close()
  const reopened=await openTurnMarks(facility)
  assert.deepEqual((await reopened.run({type:'list',sessionId:'甲'})).marks,[{turn:2,title:'原题',starred:true,note:'备注'}])
  await reopened.close()
})
