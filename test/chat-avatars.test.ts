import test from 'node:test'
import assert from 'node:assert/strict'
import { defaultAvatars, initialState, type BoardControllerFace } from '../src/shared/model.ts'
import { avatarCss, defaults, installChatAvatars } from '../src/client/chat-avatars.ts'
import { WatchStore } from '../src/host/store.ts'

test('默认小猫在右、机器人在左，圆角方形，只装饰原生输入、追问和回答', () => {
  const css = avatarCss(defaultAvatars)
  assert.notEqual(defaults.user, defaults.ai)
  for (const image of Object.values(defaults)) {
    assert.match(image, /^data:image\/png;base64,iVBOR/)
    const png = Buffer.from(image.split(',')[1], 'base64')
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [128, 128])
  }
  assert.ok(css.includes(`right:0;background-image:url("${defaults.user}")`))
  assert.ok(css.includes(`left:0;background-image:url("${defaults.ai}")`))
  assert.match(css, /border-radius:22%/)
  assert.match(css, /user.*steering/)
  assert.match(css, /assistant-step.*data-chat-group-part="response"/)
  assert.doesNotMatch(css, /tool-call|turn-process"|content:"User"|content:"AI"/)
  assert.match(css, /pointer-events:none/)
})

test('切换默认图不覆盖已选的图片、尺寸和圆形偏好', () => {
  const user = 'data:image/png;base64,iVBORw0KGgoAAA=='
  const css = avatarCss({ ...defaultAvatars, user, size: 36, round: true })
  assert.ok(css.includes(user) && css.includes(defaults.ai) && !css.includes(defaults.user))
  assert.match(css, /width:36px;height:36px;border-radius:50%/)
})

test('旧工作台默认有头像，关闭、重新打开和清除自定义图片均保留其他偏好', async () => {
  let saved: unknown = initialState()
  const open = () => new WatchStore({ get: () => saved, set: async state => { saved = state } })
  const value = { ...defaultAvatars, enabled: false, size: 40, round: false, ai: 'data:image/png;base64,iVBORw0KGgoAAA==' }
  await open().command({ type: 'chatAvatars', value })
  assert.deepEqual(open().snapshot().settings.chatAvatars, value)
  assert.equal(avatarCss(value), '')
  await open().command({ type: 'chatAvatars', value: { ...value, enabled: true, ai: undefined } })
  const css = avatarCss(open().snapshot().settings.chatAvatars!)
  assert.ok(css.includes(defaults.ai) && css.includes('40px') && css.includes('22%'))
  assert.deepEqual(open().snapshot().settings.chatBackground, initialState().settings.chatBackground)
})

test('拒绝外部链接、样式注入、超大图片和无效尺寸', async () => {
  const store = new WatchStore({ get: initialState, set: async () => { assert.fail() } })
  for (const patch of [{ user: 'https://example.org' }, { ai: 'data:image/png;base64,iVBORw0KGgoAAA")}' }, { user: 'data:image/png;base64,iVBORw0KGgo' + 'A'.repeat(100000) }, { size: 0 }, { size: 49 }]) {
    const value = { ...defaultAvatars, ...patch }
    assert.equal(avatarCss(value), '')
    await assert.rejects(store.command({ type: 'chatAvatars', value }))
  }
})

test('总开关即时移除全部样式，卸载时清除订阅', () => {
  const board = initialState()
  let notify = () => {}, stopped = false, removed = false
  const sheet = { dataset: {}, textContent: '', remove() { removed = true } }
  const doc = { createElement: () => sheet, head: { append() {} } } as unknown as Document
  const stop = installChatAvatars({ subscribe(fn) { notify = fn; return () => { stopped = true } }, getSnapshot: () => ({ board }) as ReturnType<BoardControllerFace['getSnapshot']> }, doc)
  assert.ok(sheet.textContent.includes(defaults.user))
  board.settings.chatAvatars = { ...defaultAvatars, enabled: false }; notify(); assert.equal(sheet.textContent, '')
  board.settings.chatAvatars.enabled = true; notify(); assert.ok(sheet.textContent.includes(defaults.ai))
  stop(); assert.ok(stopped && removed)
})
