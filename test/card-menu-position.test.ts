import test from 'node:test'
import assert from 'node:assert/strict'
import { cardMenuPosition } from '../src/client/ui/card-menu-position.ts'

test('卡片菜单可越过短列上沿或下沿，空间不够时改放侧面', () => {
  const pos = (top: number, left = 450) => cardMenuPosition({ top, bottom: top + 24, left, right: left + 26 }, 208, 360, 960, 640)
  assert.equal(pos(180).top, 209)
  assert.equal(pos(590).top, 225)
  assert.equal(pos(310).left, 237)
  assert.equal(pos(310, 10).left, 41)
  assert.equal(pos(310).maxHeight, 624)
})

test('窗口比菜单矮时只保留边距，调整尺寸后可恢复完整高度', () => {
  const anchor = { top: 135, bottom: 159, left: 145, right: 171 }
  assert.deepEqual(cardMenuPosition(anchor, 208, 410, 320, 300), { left: 8, top: 8, maxHeight: 284 })
  assert.ok(cardMenuPosition(anchor, 208, 410, 320, 760).maxHeight > 410)
})
