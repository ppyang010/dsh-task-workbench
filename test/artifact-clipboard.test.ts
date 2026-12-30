import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { artifactDirectory, artifactPath } from '../src/client/artifact-preview.ts'
import { fileCopyRequest, resolveArtifactFile } from '../src/host/artifact-clipboard.ts'

test('复制目录保留根路径和文件夹中的特殊字符', () => {
  assert.equal(artifactDirectory(artifactPath('./中文 #1/demo.html','/tmp')),'/tmp/中文 #1')
  assert.equal(artifactDirectory('/demo.html'),'/')
  assert.equal(artifactDirectory('C:/demo.html'),'C:/')
})

test('仅允许复制会话当前轮次的实际文件，拒绝目录、失效路径及未列出的文件', async () => {
  const history = {session:{cwd:process.cwd()}, events:[
    {type:'turn/start',seq:1,data:{turn:1}},
    {type:'assistant/message',seq:2,data:{message:{role:'assistant',content:[{type:'text',text:'[文档](<./README.md>)'}]}}},
    {type:'deliverables/presented',seq:3,data:{turn:1,files:[{path:'./src'},{path:'./missing-file-466.html'}]}},
  ]}
  assert.equal(await resolveArtifactFile(history,1,'./README.md'),resolve('README.md'))
  await assert.rejects(resolveArtifactFile(history,2,'./README.md'),/本轮/)
  await assert.rejects(resolveArtifactFile(history,1,'./package.json'),/本轮/)
  await assert.rejects(resolveArtifactFile(history,1,'./src'),/无法读取/)
  await assert.rejects(resolveArtifactFile(history,1,'./missing-file-466.html'),/已删除/)
  assert.equal(fileCopyRequest.safeParse({sessionId:'test',turn:1,path:'a\n.txt'}).success,false)
})
