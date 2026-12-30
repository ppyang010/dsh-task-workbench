import test from 'node:test'
import assert from 'node:assert/strict'
import { archiveFeedback } from '../src/client/ui/archive-feedback.ts'

const targets = ['a','b'].map(id => ({id,title:id}))
const items = targets.map(({id,title}) => ({sessionId:id,title,ok:true,message:'已归档'}))
test('单条和批量归档成功后仅提示，无需再次确认', () => {
  assert.equal(archiveFeedback(targets.slice(0,1),{items:[items[0]]}).notice,'会话已归档')
  assert.equal(archiveFeedback(targets,{items}).notice,'已归档 2 条会话')
})
test('归档异常保留明细，仅重试失败项，完成后自动关闭', () => {
  const partial = archiveFeedback(targets,{items:[items[0],{...items[1],ok:false,message:'正在运行'}]})
  assert.equal(partial.notice,'')
  assert.equal(archiveFeedback(targets,{items:[items[1]]},partial.result).notice,'已归档 2 条会话')
  assert.equal(archiveFeedback(targets,{items,syncWarning:'同步异常'}).notice,'')
  const missing = archiveFeedback(targets,{items:[items[0]]})
  assert.equal(missing.notice,'');assert.equal(missing.result.items[1].ok,false)
})
