import test from 'node:test'
import assert from 'node:assert/strict'
import { artifactAddress, artifactPath } from '../src/client/artifact-preview.ts'
import { artifactTarget, createArtifactIndex } from '../src/shared/outline-groups.ts'
import { readingAtFrame } from '../src/client/outline-navigation.ts'

test('产物跟随当前轮或之前最近的可见轮次，没有更早记录时回退到最新产物',()=>{
  const items=[12,45,283].map(turn=>({row:{turn}}))
  assert.equal(artifactTarget(items,45),45)
  assert.equal(artifactTarget(items,46),45)
  assert.equal(artifactTarget(items,300),283)
  assert.equal(artifactTarget(items,2),283)
  assert.equal(artifactTarget(items),283)
  assert.equal(artifactTarget([],2),undefined)
  assert.equal(artifactTarget([items[0],items[2]],45),12)
})

test('原生文件地址保留绝对路径安全编码空格、井号和中文',()=>{
  assert.equal(artifactAddress('session-a',artifactPath('./a/../图 #1.png','/demo')),'dsh-resource://file/session/session-a//demo/%E5%9B%BE%20%231.png')
  assert.equal(artifactAddress('s',artifactPath('D:\\demo\\a.md')),'dsh-resource://file/session/s/D:/demo/a.md')
  assert.equal(artifactPath('../a.txt','/demo/work'),'/demo/a.txt')
  for(const path of ['https://example.com/a.png','//host/a.png','file:///a','a\n.md','']) assert.throws(()=>artifactPath(path,'/demo'))
  assert.throws(()=>artifactPath('a.png'))
})
test('更新一个回答只重建该轮文件列表，移除无文件和已删除的轮次',()=>{
  const index=createArtifactIndex()
  const rows=Array.from({length:300},(_,i)=>({turn:i+1,seq:i,prompt:'',response:`[图](</demo/${i}.png>)`}))
  const first=index(rows)
  const updated=index([{...rows[0]},{...rows[1],response:'[新文件](./b.md)'},{...rows[2],response:''}])
  assert.equal(first.size,300);assert.equal(updated.size,2)
  assert.equal(updated.get(1),first.get(1));assert.equal(updated.get(2)?.[0].path,'./b.md')
})
test('同一帧的阅读记忆与大纲跟随共用一次查询，滚动后重新测量',()=>{
  let calls=0
  const box={scrollTop:0,querySelectorAll(){calls++;return []}} as unknown as HTMLElement
  readingAtFrame(box,1);readingAtFrame(box,1);assert.equal(calls,1)
  box.scrollTop=100;readingAtFrame(box,1);readingAtFrame(box,2);assert.equal(calls,3)
})
