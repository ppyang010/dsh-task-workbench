import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultMarkers, initialState, type BoardControllerFace } from '../src/shared/model.ts'
import { WatchStore } from '../src/host/store.ts'
import { installChatMarkers, markerCss } from '../src/client/chat-markers.ts'
import { railRows, userRows } from '../src/client/chat-avatars.ts'
import { turnLabelWidth, lineClearance, turnRanges } from '../src/client/turn-labels.ts'

test('两侧轮号连同井号顺时针侧排，固定占宽，保留点击区域', () => {
  const css = markerCss(defaultMarkers)
  assert.equal(turnLabelWidth, 12)
  assert.equal(lineClearance, 4)
  assert.match(css, /content:"#" attr\(data-dtw-turn\)/)
  assert.match(css, /--dtw-turn:"#" attr\(data-chat-turn\)/)
  assert.match(css, /11px\/12px ui-monospace/)
  assert.match(css, /writing-mode:vertical-rl;text-orientation:sideways;direction:ltr/)
  assert.match(css, /--dtw-gutter:12px/)
  assert.match(css, /min-height:24px/)
})

test('同轮各段填满原生行距，跳过新提问和轮末操作栏，金线覆盖整个气泡', () => {
  const css = markerCss(defaultMarkers)
  assert.ok(css.includes(`${railRows}::after{left:`))
  assert.match(railRows, /:not\(.*flow-kind="user".*flow-kind="turn-tail"/)
  assert.match(railRows, /data-turn-process-hidden/)
  assert.match(css, /--dtw-gap:var\(--dsh-chat-flow-gap, 0px\)/)
  assert.match(css, /top:calc\(-1 \* var\(--dtw-gap\)\);background:#79afe4/)
  assert.ok(css.includes(`${userRows} :is([data-message-bubble]`))
  assert.match(css, /width:2px;top:0;bottom:0/)
  assert.match(markerCss({ ...defaultMarkers, width: 3 }), /width:3px;top:0;bottom:0/)
  assert.match(css, /::after\{right:0;border-radius:99px;background:#e4a433/)
  assert.doesNotMatch(css, /background-color|--dsw-specific-bubble|tool-call/)
  assert.match(css, /data-ds-dark-theme/)
})

test('按原生编号分隔，追问不增加轮次，横线和编号可独立关闭', () => {
  const value = { ...defaultMarkers, lines: false }
  const css = markerCss(value)
  assert.ok(css.includes(`${userRows}[data-chat-flow-kind="user"][data-chat-turn]`))
  assert.match(css, /attr\(data-chat-turn\)/)
  assert.doesNotMatch(css, /counter-|data-message-bubble/)
  const plain = markerCss({ ...value, numbers: false })
  assert.doesNotMatch(plain, /attr\(/)
  assert.match(plain, /linear-gradient/)
  assert.equal(markerCss({ ...value, dividers: false }), '')
  assert.doesNotMatch(markerCss({ ...defaultMarkers, dividers: false }), /padding-top|第 /)
})

test('旧偏好默认显示双侧吸顶编号，独立于横线编号，关闭后释放边距', () => {
  const css = markerCss(defaultMarkers)
  assert.match(css, /button\[data-dtw-turn\]/)
  assert.doesNotMatch(css, /\[data-slot="conversation.chat.node"\]::before/)
  assert.ok(css.includes(`${userRows}[data-chat-turn]`))
  assert.match(css, /--dtw-turn:"#" attr\(data-chat-turn\)/)
  assert.match(css, /\[data-message-bubble\]::before/)
  assert.match(css, /position:sticky/)
  assert.match(css, /"第 " attr\(data-chat-turn\)/)
  assert.match(markerCss({ ...defaultMarkers, numbers: false, dividers: false }), /position:sticky/)
  const off = markerCss({ ...defaultMarkers, sideNumbers: false })
  assert.doesNotMatch(off, /sticky|--dtw-gutter|data-dtw-turn/)
  assert.match(off, /"第 " attr\(data-chat-turn\)/)
  assert.doesNotMatch(markerCss({ ...defaultMarkers, lines: false }), /sticky|--dtw-gutter/)
})

test('同轮多段回复、工具和追问共享一个编号，定位首问，下一轮另起', () => {
  const row = (chatFlowKind: string, chatTurn = '277') => ({ dataset: { chatFlowKind, chatTurn } })
  const first = row('user'), process = row('turn-process'), last = row('assistant-step')
  const next = row('user', '278'), reply = row('assistant-step', '278')
  const ranges = turnRanges([first, process, row('assistant-step'), row('tool-call'), row('steering'), row('assistant-step'), last, next, reply])
  assert.deepEqual([...ranges.keys()], ['277', '278'])
  assert.equal(ranges.get('277')?.question, first)
  assert.equal(ranges.get('277')?.first, process)
  assert.equal(ranges.get('277')?.last, last)
  assert.equal(ranges.get('278')?.question, next)
  assert.equal(ranges.get('278')?.first, reply)
})

test('分页缺少首问时不误跳到追问或其他轮次，只有提问时不显示左标', () => {
  const ranges = turnRanges([{ dataset: { chatTurn: '3', chatFlowKind: 'steering' } },
    { dataset: { chatTurn: '4', chatFlowKind: 'user' } }, { dataset: { chatTurn: '', chatFlowKind: 'assistant-step' } }])
  assert.deepEqual([...ranges.keys()], ['3'])
  assert.equal(ranges.get('3')?.question, undefined)
})

test('显示设置可持久化，兼容旧偏好，拒绝不安全色值和非法宽度', async () => {
  let saved: unknown = { ...initialState(), settings: { autoCollect: true } }
  const open = () => new WatchStore({ get: () => saved, set: async value => { saved = value } })
  const value = { ...defaultMarkers, numbers: false, ai: '#123456', width: 5, sideNumbers: false }
  await open().command({ type: 'chatMarkers', value })
  const store = open()
  assert.deepEqual(store.snapshot().settings.chatMarkers, value)
  assert.equal(store.snapshot().settings.autoCollect, true)
  for (const patch of [{ width: 0 }, { width: 6 }, { width: 2.5 }, { user: 'red' }, { ai: '#abc123;}body{}' }]) {
    const invalid = { ...value, ...patch }
    assert.equal(markerCss(invalid), '')
    await assert.rejects(store.command({ type: 'chatMarkers', value: invalid }))
  }
  assert.deepEqual(store.snapshot().settings.chatMarkers, value)
})

test('沿用工作台订阅，关闭时不占空间，卸载释放样式和订阅', () => {
  const board = initialState()
  let notify = () => {}, removed = false, stopped = false
  const sheet = { dataset: {}, textContent: '', remove() { removed = true } }
  const doc = { createElement: () => sheet, head: { append() {} } } as unknown as Document
  const stop = installChatMarkers({ subscribe(fn) { notify = fn; return () => { stopped = true } }, getSnapshot: () => ({ board }) as ReturnType<BoardControllerFace['getSnapshot']> }, doc)
  assert.equal(sheet.textContent, markerCss(defaultMarkers))
  board.settings.chatMarkers = { ...defaultMarkers, dividers: false, lines: false }
  notify()
  assert.equal(sheet.textContent, '')
  stop()
  assert.ok(removed && stopped)
})
