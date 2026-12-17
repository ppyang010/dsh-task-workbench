import test from 'node:test'
import assert from 'node:assert/strict'
import { BoardController, type RemoteFace } from '../src/client/controller.ts'
import type { RuntimeFace } from '../src/client/runtime.ts'

const catalog = { groups: [{ id: 'local', name: '本地', models: [{ id: 'a', name: '测试', reasoning: { defaultEffort: 'medium', efforts: [{ id: 'medium', name: '中' }] } }] }], failures: [] }
const notFound = (endpoint: string) => new Error(`transport failure for /api/${endpoint}: HTTP 404`)
function fixture(call: RemoteFace['call']) {
  const routes: string[] = []
  const controller = new BoardController({ call: async (channel, endpoint, payload, signal) => {
    routes.push(endpoint)
    assert.equal(channel, '/api'); assert.deepEqual(payload, { args: {} })
    return call(channel, endpoint, payload, signal)
  } }, {} as RuntimeFace)
  return { routes, load: controller.loadModelCatalog }
}
test('新版目录返回推理选项和部分失败时不再读取旧接口', async () => {
  const result = { ...catalog, failures: [{ id: 'offline' }] }
  const { routes, load } = fixture(async () => ({ ok: true, value: { ...result, routableProviders: ['local'] } }))
  assert.deepEqual(await load(new AbortController().signal), result)
  assert.deepEqual(routes, ['models/catalog'])
})
test('仅在新版目录路由缺失时回退旧接口，共用截止信号', async () => {
  let first: AbortSignal | undefined
  const { routes, load } = fixture(async (_, endpoint, __, signal) => {
    if (endpoint === 'models/catalog') { first = signal; throw notFound(endpoint) }
    assert.ok(first && first === signal); return { ok: true, value: catalog }
  })
  assert.deepEqual(await load(new AbortController().signal), catalog)
  assert.deepEqual(routes, ['models/catalog', 'session/modelCatalog'])
})
test('两版接口都缺失时提示检查版本', async () => {
  const { routes, load } = fixture(async () => ({ ok: false, error: { code: 'gateway/method-unavailable' } }))
  await assert.rejects(load(new AbortController().signal), /缺少模型目录接口/)
  assert.equal(routes.length, 2)
})
test('连接、权限、格式、服务错误均不回退，不泄露原始错误', async () => {
  for (const [fn, message] of [
    [async () => { throw Error('私有信息') }, /无法连接/], [async () => { throw Error('HTTP 403') }, /无权/],
    [async () => ({ ok: true, value: {} }), /格式/], [async () => ({ ok: false, error: { message: '私有信息' } }), /服务暂不可用/],
  ] as const) {
    const { routes, load } = fixture(fn)
    await assert.rejects(load(new AbortController().signal), (e: Error) => message.test(e.message) && !e.message.includes('私有信息'))
    assert.equal(routes.length, 1)
  }
})
test('关闭设置时中止在途请求，不继续回退', async () => {
  const stop = new AbortController()
  const { routes, load } = fixture(async (_, endpoint) => { stop.abort(); throw notFound(endpoint) })
  await assert.rejects(load(stop.signal), { name: 'AbortError' }); assert.equal(routes.length, 1)
})
