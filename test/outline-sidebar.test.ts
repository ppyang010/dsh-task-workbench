import assert from 'node:assert/strict'
import test from 'node:test'
import { registerOutline, toggleOutline } from '../src/client/ui/Outline.tsx'
import { HEADER_OPTIONS } from '../src/client/header-entry.tsx'

function sidebar(expanded: boolean, active: string, sessions: string[]) {
  const calls: string[] = []
  const tabs = sessions.map(sessionId => ({ sessionId, kind: 'dtw-outline', tabId: `大纲-${sessionId}` }))
  return {
    calls,
    isExpanded: () => expanded,
    active: () => ({kind: active}),
    openTabs: { getSnapshot: () => tabs },
    focus: (id: string) => calls.push(`聚焦 ${id}`),
    openTab: (kind: string) => calls.push(`打开 ${kind}`),
    toggleExpanded: () => calls.push(expanded ? '收起' : '展开'),
  }
}

test('大纲按钮在当前会话首次打开时保留原标签，不误用其他会话的标签', () => {
  const panel = sidebar(true, 'files', ['甲'])
  toggleOutline(panel, '乙')
  assert.deepEqual(panel.calls, ['打开 dtw-outline'])
})

test('切到其他标签后点大纲只聚焦原标签，当前大纲再次点击收起看板', () => {
  const files = sidebar(true, 'files', ['甲', '乙'])
  toggleOutline(files, '乙')
  assert.deepEqual(files.calls, ['聚焦 大纲-乙'])
  const outline = sidebar(true, 'dtw-outline', ['乙'])
  toggleOutline(outline, '乙')
  assert.deepEqual(outline.calls, ['收起'])
})

test('原生看板手动收起后，重新展开时复用已有大纲', () => {
  for (const active of ['files', 'dtw-outline']) {
    const panel = sidebar(false, active, ['甲'])
    toggleOutline(panel, '甲')
    assert.deepEqual(panel.calls, ['展开', '聚焦 大纲-甲'])
  }
})

test('右栏、添加页和聊天顶部使用同一个大纲，卸载时释放全部注册', () => {
  const registrations: string[] = []
  const track = (key: string) => {
    registrations.push(key)
    return () => assert.equal(registrations.pop(), key)
  }
  const ctx: Record<string, unknown> = {
    sidebarRightTabs: { register({id,kind,guide}: any) {
      assert.equal(kind, 'dtw-outline')
      assert.equal(guide[0].title(), '会话大纲')
      return track(id)
    } },
    slots: {
      inject: (_name: string, mount: () => unknown) => mount(),
      register: ({name,key,id,order}: any) => {
        if (name === HEADER_OPTIONS.name) assert.deepEqual([HEADER_OPTIONS.order, 12, order], [11, 12, 13], '工作台、侧边、大纲依次排列')
        return track(`${name}/${key ?? id}`)
      },
    },
  }
  const dispose = registerOutline({ get: (name: string) => ctx[name] }, {} as Parameters<typeof registerOutline>[1])
  assert.deepEqual(registrations, ['ppyang010-task-workbench-outline', 'sidebar.right.pane.tab/ppyang010-task-workbench-outline', 'conversation.session.header.actions/dtw-outline'])
  dispose()
  assert.deepEqual(registrations, [])
})
