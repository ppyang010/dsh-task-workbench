import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { createElement } from 'react'
import { complexDiagram, DiagramCache, maxDiagramLength, supportsBeautiful } from '../src/shared/diagram.ts'
import { DiagramEngine } from '../src/client/diagram-engine.ts'
import { MermaidFence } from '../src/client/ui/Mermaid.tsx'

const { renderToStaticMarkup } = createRequire(import.meta.url)('react-dom/server')

test('手动模式只显示原始代码与渲染入口，流式输出和空块保留原样', () => {
  const render = (code: string, streaming = false) => renderToStaticMarkup(createElement(MermaidFence, {code, streaming}, createElement('pre', null, '原始代码')))
  assert.equal(render('graph LR', true), '<pre>原始代码</pre>')
  assert.equal(render('   '), '<pre>原始代码</pre>')
  const ready = render('graph LR\nA-->B')
  assert.match(ready, /渲染图表/); assert.match(ready, /原始代码/)
  assert.doesNotMatch(ready, /<iframe|<img|<svg|<script/)
})

test('复杂度按长度、行数及连线估算，超限降级为手动', () => {
  assert.equal(complexDiagram('graph TD\nA-->B'), false)
  for (const input of ['A'.repeat(3001), 'A\n'.repeat(61), 'A-->B;'.repeat(70)]) assert.equal(complexDiagram(input), true)
})

test('图表缓存按近用顺序及总容量淘汰，主题分离且支持清空', () => {
  const cache = new DiagramCache(2, 20)
  cache.set('light', 'one'); cache.set('dark','two'); assert.equal(cache.get('light'),'one')
  cache.set('x','three'); assert.equal(cache.get('dark'),undefined)
  cache.set('y','1234567890123'); assert.equal(cache.get('light'),undefined)
  cache.set('z','a'.repeat(21)); assert.equal(cache.get('z'),undefined)
  cache.clear(); assert.equal(cache.get('y'),undefined)
})

test('美化引擎仅处理支持的图形，避免把原生语法误当作普通流程图', () => {
  for (const header of ['flowchart LR','graph TD','sequenceDiagram','erDiagram','classDiagram','stateDiagram-v2','xychart-beta']) assert.ok(supportsBeautiful(header + '\nA-->B'), header)
  for (const code of ['pie\ntitle 统计','gantt\ntitle 时间线','mindmap\n root','graph LR\nA-->B;B-->C','flowchart TD\nA -->','graph TB\nA@{shape: rect}', '%%{init: {}}%%\ngraph TD\nA-->B']) assert.ok(!supportsBeautiful(code), code)
})

test('切走时排队任务不加载引擎，超限、卸载和资源错误不会阻塞后续任务', async () => {
  const requests: unknown[] = []
  const methods: string[] = []
  const engine = new DiagramEngine({call: async (_channel, method, value) => { methods.push(method.split('/').at(-1)!); requests.push(value); return {ok:false} }})
  const cancel = new AbortController(), active = new AbortController()
  const job = engine.render('graph TD\nA-->B', false, cancel.signal, () => true)
  cancel.abort(); await assert.rejects(job, {name:'AbortError'})
  const draw = (code: string) => engine.render(code, false, active.signal, () => true)
  await assert.rejects(draw('x'.repeat(maxDiagramLength+1)), /安全上限/)
  assert.equal(requests.length,0)
  await assert.rejects(draw('graph LR\nA-->B'), /无法加载/)
  await assert.rejects(draw('pie\n"A":42'), /无法加载/)
  assert.deepEqual(methods,['beautifulChunk','diagramChunk','diagramChunk'])
  assert.deepEqual(requests,methods.map(() => ({args:{index:0}})))
  engine.dispose(); await assert.rejects(draw('graph LR'), {name:'AbortError'})
})
