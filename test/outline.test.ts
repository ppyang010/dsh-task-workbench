import test from 'node:test'
import assert from 'node:assert/strict'
import { outlineText } from '../src/host/outline.ts'
import { headings, matchTurn, mergeTurns, outlineRequest } from '../src/shared/outline.ts'

test('大纲仅取用户提问和每轮最后的可见文字，排除继承消息、内部推理和工具输出', () => {
  const user = (seq: number, text: string) => ({seq, type:'user/message', data:{source:{kind:'user'}, content:[{type:'text',text}]}})
  const answer = (seq: number, text: string) => ({seq,type:'assistant/message',data:{message:{role:'assistant',content:[{type:'reasoning',text:'不可见'},{type:'text',text}]}}})
  const { rows } = outlineText({inheritedEventCount:2,events:[{type:'turn/start',seq:1,data:{turn:1}}, user(2,'继承消息'),
    {type:'turn/start',seq:3,data:{turn:2}},user(4,'如何查找'),answer(5,'进度'),{type:'tool/result',seq:6,data:{}},answer(7,'最终结果'),answer(8,'')]})
  assert.deepEqual(rows,[{turn:2,seq:3,prompt:'如何查找',response:'最终结果'}])
  assert.equal(outlineRequest.safeParse({sessionId:'a',path:'其他'}).success,false)
})

test('完整问答可搜索预览之外的文字，保留原生跳转序号和最新轮次', () => {
  const row = {turn:4,seq:21,prompt:'问题',response:'内容'.repeat(120)+'测试ABC'}
  const results = mergeTurns([{...row,seq:20,response:'内容…'},{...row,turn:5,seq:26,response:''}], [row])
  assert.equal(results.length,2)
  assert.equal(results[0].seq,20)
  assert.equal(results.filter(r=>matchTurn(r,' 测试abc ')).length,1)
})

test('多级标题保留层级、同名顺序，跳过代码块中的标题', () => {
  const rows = headings('## **步骤**\n```sh\n# 注释\n```\n### 步骤\n~~~\n## 示例\n~~~\n# [结尾](url)')
  assert.deepEqual(rows.map(h=>[h.level,h.title,h.index]),[[2,'步骤',0],[3,'步骤',1],[1,'结尾',2]])
})
