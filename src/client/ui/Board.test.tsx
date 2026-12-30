import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { createElement, type ReactElement } from 'react'
import { initialState, type BoardControllerFace, type ClientState, type SessionView, type WatchEntry } from '../../shared/model.js'
import { AddDialog, MyFocusBoard } from './Board.js'
import { OrganizeFocus } from './OrganizeFocus.tsx'
import { summaryProgress } from './SummaryProgress.tsx'
import { workspaceList } from './WorkspaceFocus.tsx'
import { orderByActivity, focusPreview, reviewCandidates, workspacePreview } from './board-helpers.js'
import { titleRows } from './TitleBatch.tsx'
import { afterSessionId, formatUpdatedAt, getAddDisabledReason, getBoardRows, groupWorkspaces, groupWorkspaceId, orderWorkspaceGroups, groupOrderStillCurrent, matchesRow, matchesSession, uniqueSessions, workspaceOptions } from './board-helpers.js'
import { initialGroupOrder, type GroupOrderControllerFace } from '../../shared/group-order.ts'

const { renderToStaticMarkup } = createRequire(import.meta.url)('react-dom/server') as { renderToStaticMarkup: (element: ReactElement) => string }
const entry = (sessionId: string, values: Partial<WatchEntry> = {}): WatchEntry => ({ sessionId, columnId: 'focus', note: '', source: 'manual', addedAt: 1, updatedAt: 1, version: 1, ...values })
const session = (id: string, values: Partial<SessionView> = {}): SessionView => ({ id, title: `会话 ${id}`, workspaceId: 'work-1', workspaceTitle: '产品工作区', updatedAt: Date.now(), status: 'idle', archived: false, missing: false, subagent: false, openable: true, ...values })
const client = (values: Partial<ClientState> = {}): ClientState => ({ board: initialState(), sessions: [], loading: false, saving: false, connected: true, runtimeReady: true, ...values })

test('会话管理归档筛选可与关键词和工作区组合使用', () => {
  const rows = [session('a'), session('b', { archived: true }), session('c', { archived: true, workspaceId: 'work-2' })]
  const ids = (filter: '全部' | '未归档' | '已归档', query = '会话') => rows.filter(s => matchesSession(s, query, 'work-1', filter)).map(s => s.id)
  assert.deepEqual(ids('全部'), ['a', 'b'])
  assert.deepEqual(ids('未归档'), ['a'])
  assert.deepEqual(ids('已归档'), ['b'])
  assert.deepEqual(ids('已归档', '会话 a'), [])
})

test('会话管理支持搜索已归档并恢复，原会话和子代理的操作分别受限', () => {
  const archived = session('a', { archived: true, openable: false })
  assert.ok(matchesSession(archived, '已归档 会话 a', 'work-1'))
  assert.ok(!matchesSession(archived, '已归档 b'))
  assert.ok(!matchesSession(session('已归档'), '已归档'))
  const html = renderToStaticMarkup(createElement(AddDialog, {
    sessions: [archived, session('b'), session('c', { archived: true, subagent: true }), session('d', { archived: true, missing: true })],
    watchedIds: new Set(['b']), initialColumn: 'focus', busy: false, openingId: null, offline: false, runtimeReady: true,
    onClose() {}, onRefresh() {}, onOpen() {}, onAdd: async () => true, onRestore: async () => true, onArchive: async () => ({ items: [] }),
  }))
  assert.match(html, /aria-pressed="true">全部<\/button>/)
  assert.match(html, /aria-pressed="false">未归档<\/button>/)
  assert.match(html, /aria-pressed="false">已归档<\/button>/)
  assert.deepEqual(html.match(/aria-label="恢复会话：会话 ."/g), ['aria-label="恢复会话：会话 a"'])
  assert.deepEqual(html.match(/aria-label="归档：会话 ."/g), ['aria-label="归档：会话 b"'])
  assert.doesNotMatch(html, /进入对话：会话 a|确认归档/)
})

test('添加已有会话时已关注与未关注的对话都能直接打开，跳转按钮独立于勾选区', () => {
  const html = renderToStaticMarkup(createElement(AddDialog, {
    sessions: [session('a'), session('b'), session('c', { archived: true }), session('d', { subagent: true }), session('e', { openable: false })],
    watchedIds: new Set(['a']), initialColumn: 'focus', busy: false, openingId: null, offline: false, runtimeReady: true,
    onClose() {}, onRefresh() {}, onOpen() {}, onAdd: async () => true,
  }))
  assert.deepEqual(html.match(/进入对话：会话 ./g)?.sort(), ['进入对话：会话 a', '进入对话：会话 b'])
  assert.doesNotMatch(html, /<label[^>]*>(?:(?!<\/label>)[\s\S])*进入对话：/)
})
function markup(state: ClientState): string {
  const controller: BoardControllerFace = {
    ...(state.recent ? { controlRecent: () => {}, collapseRecent: () => {}, archiveSessions: async () => ({ items: [] }) } : {}),
    subscribe: () => () => {}, getSnapshot: () => state,
    titleModel: async () => ({ provider: 'mock', model: 'mock' }), suggestTitle: async () => { throw new Error('仅打开卡片不得生成标题') },
    refresh: async () => {}, command: async () => true, openSession: async () => true, renameSession: async () => true, clearError: () => {},
  }
  const groupOrder: GroupOrderControllerFace = { subscribe: () => () => {}, getSnapshot: () => ({ data: initialGroupOrder(), loaded: true, loading: false, saving: false }), refresh: async () => {}, reorder: async () => true, clearError: () => {} }
  return renderToStaticMarkup(createElement(MyFocusBoard, { controller, groupOrder }))
}

test('后台随记进度区分提交、生成、保存归档、待确认与失败，不提前显示成功', () => {
  const task = { sessionId: 'a', ideaId: 'test', title: '测试' }
  const draft = { title: '测试', content: '测试摘要', partial: false }
  assert.equal(summaryProgress(undefined, false), undefined)
  assert.equal(summaryProgress(undefined, true)?.label, '正在提交…')
  assert.equal(summaryProgress(undefined, false, '请求失败')?.error, '请求失败')
  assert.equal(summaryProgress({ ...task, status: 'running' }, false)?.label, '生成摘要中')
  assert.equal(summaryProgress({ ...task, status: 'completing', draft }, false)?.label, '保存并归档中')
  assert.equal(summaryProgress({ ...task, status: 'ready', draft }, false)?.label, '草稿待确认')
  assert.equal(summaryProgress({ ...task, status: 'ready', draft, completionError: '未保存' }, false)?.label, '自动完成失败')
  assert.equal(summaryProgress({ ...task, status: 'failed', error: '超时' }, false)?.label, '摘要生成失败')
  assert.equal(summaryProgress({ ...task, status: 'completed' }, false)?.label, '已保存并归档')
})

test('最近默认六条，展开十二条，所有最近卡片都能单独移除', () => {
  const sessions = Array.from({ length: 14 }, (_, i) => session(String(i)))
  const visits = sessions.map(({ id }) => ({ id, at: 1 }))
  for (const [expandedUntil, count] of [[undefined, 6], [0, 12]] as const) {
    const html = markup(client({ sessions, recent: { visits, collapsed: false, expandedUntil } }))
    assert.equal(html.match(/dtw-recent-card/g)?.length, count)
    assert.equal(html.match(/从最近移除/g)?.length, count)
  }
})

test('最近菜单共用归档和改名操作，按历史显示撤销，排除看板分类排序和备注', () => {
  const state = client({ sessions: [session('a'), session('b')], recent: {collapsed: false, visits: ['a','b'].map(id => ({id, at: 1}))} })
  state.board.titleHistory = [{sessionId:'a', previous:'原名', applied:'会话 a'}]
  state.board.entries = [entry('b')]
  const [a,b] = markup(state).match(/<article[^>]*dtw-recent-card[\s\S]*?<\/article>/g) ?? []
  assert.ok(a && b)
  for (const card of [a,b]) {
    for (const action of ['复制 ID','复制名称和 ID','修改会话名','AI 智能重命名','批量智能重命名','归档会话']) assert.ok(card.includes(action), action)
    assert.doesNotMatch(card, /移动到|置顶|组内排序|备注/)
  }
  assert.match(a, /加入我的关注/); assert.match(a, /撤销智能重命名/)
  assert.match(b, /取消关注/); assert.doesNotMatch(b, /撤销智能重命名/)
})

test('最近批量改名只预选当前会话，未关注仅在最近手动操作时可选', () => {
  const state = client({ sessions: [session('a'), session('b'), session('c',{sidechat:true}),session('d')], recent: {collapsed:false, visits:[...'abc'].map(id=>({id,at:1}))} })
  const rows = titleRows(state, [...'abcd'], undefined, 'b')
  assert.deepEqual(rows.filter(r=>r.checked).map(r=>r.id), ['b'])
  assert.deepEqual(rows.filter(r=>!r.blocked).map(r=>r.id), ['a','b'])
  assert.ok(titleRows(state, ['a'])[0].blocked)
  assert.ok(titleRows(state, ['a'], 'focus', 'a')[0].blocked)
  assert.equal(state.board.entries.length, 0)
})

test('精简卡片将分类收进菜单并在时间旁显示来源，状态位于标题右侧并保留打开与空闲状态', () => {
  const html = markup(client({ board: { ...initialState(), entries: [entry('a', { source: 'auto', note: '备注内容' })] }, sessions: [session('a')] }))
  const card = html.match(/<article[\s\S]*?<\/article>/)?.[0] ?? ''
  const menu = card.slice(card.indexOf('<details'))
  assert.match(menu, /role="group" aria-label="移动到"/)
  assert.match(menu, /aria-label="移到阶段完成：会话 a"/)
  assert.doesNotMatch(menu, /<select|aria-label="移到我的关注：会话 a"/)
  assert.match(menu, /aria-label="移到暂时搁置：会话 a"/)
  assert.match(menu, /取消关注/)
  assert.equal((card.match(/aria-label="取消关注：会话 a"/g) ?? []).length, 1)
  assert.doesNotMatch(card, /dtw-card-unfollow/)
  assert.match(html, />多选<\/button>/)
  assert.doesNotMatch(menu, /关注来源|自动纳入/)
  assert.match(card, /<\/time><span class="dtw-source"><span class="dtw-sr-only">关注来源：<\/span>自动纳入<\/span>/)
  assert.match(menu, /复制 Session ID/)
  assert.match(menu, /复制名称和 ID/)
  const [primary, extra] = menu.split('<details class="dtw-card-extra">')
  assert.match(primary, /aria-label="复制 Session ID：会话 a"/)
  assert.match(primary, /aria-label="复制名称和 ID：会话 a"/)
  assert.doesNotMatch(primary, /aria-label="编辑备注：会话 a"/)
  assert.match(extra, /aria-label="编辑备注：会话 a"/)
  assert.doesNotMatch(html, /dtw-quick-rename/)
  assert.equal(card.match(/AI 智能重命名：会话 a/g)?.length, 1)
  assert.ok(primary.indexOf('dtw-menu-rename') < primary.indexOf('dtw-menu-move'))
  assert.match(primary, /aria-label="AI 智能重命名：会话 a"/)
  assert.doesNotMatch(extra, /aria-label="AI 智能重命名：会话 a"/)
  assert.doesNotMatch(card.slice(0, card.indexOf('<details')), /<select/)
  assert.match(card, /class="dtw-card-head">[\s\S]*?<\/h3><span class="dtw-status dtw-status-idle"/)
  assert.match(card, /<footer class="dtw-card-actions"><div class="dtw-card-info"><time class="dtw-card-updated"/)
  assert.match(card, /不等同于上次 AI 回复时间/)
  assert.doesNotMatch(card, /dtw-card-meta/)
  assert.equal((card.match(/<time/g) ?? []).length, 1)
  assert.equal((card.match(/dtw-status-idle/g) ?? []).length, 1)
  assert.match(card, /打开对话/)
  assert.match(card, /备注内容/)
  assert.match(card, /title="会话 a"/)
  assert.match(card, /data-dtw-status="idle"/)
})

test('等我处理可直接移到搁置，搁置可直接移回我的关注，同步卡片的移动控件禁用', () => {
  const html = markup(client({
    board: { ...initialState(), entries: [entry('waiting', { columnId: 'waiting' }), entry('later', { columnId: 'later' }), entry('running')] },
    sessions: [session('waiting'), session('later'), session('running', { status: 'running' })],
  }))
  const cards = html.match(/<article[\s\S]*?<\/article>/g) ?? []
  assert.match(cards.find(card => card.includes('data-dtw-session="waiting"')) ?? '', /aria-label="移到暂时搁置：会话 waiting"/)
  assert.match(cards.find(card => card.includes('data-dtw-session="later"')) ?? '', /aria-label="移到我的关注：会话 later"/)
  assert.match(cards.find(card => card.includes('data-dtw-mirrored="true"')) ?? '', /disabled="" aria-label="移到暂时搁置：会话 running"/)
})

test('活动会话卡片标记整卡呼吸状态，空闲卡片保持静态', () => {
  const html = markup(client({
    board: { ...initialState(), entries: [entry('a'), entry('b'), entry('c')] },
    sessions: [session('a', { status: 'running' }), session('b', { status: 'waiting' }), session('c', { status: 'unread' })],
  }))
  assert.match(html, /data-dtw-status="running"/)
  assert.match(html, /data-dtw-status="waiting"/)
  assert.match(html, /data-dtw-status="unread"/)
  assert.doesNotMatch(html, /data-dtw-status="idle"/)
})

test('有等待回应时突出统计，镜像不重复计数，保留具体审批原因', () => {
  const html = markup(client({ board: { ...initialState(), entries: [entry('a'), entry('b')] },
    sessions: [session('a', { status: 'waiting', waitingLabel: '等待审批' }), session('b', { status: 'unread' })] }))
  assert.match(html, /data-needs-reply="true" aria-label="筛选等待回应会话"[^>]*><i[^>]*><\/i><strong>1<\/strong>等待回应/)
  assert.equal(html.match(/data-needs-reply/g)?.length, 1)
  assert.match(html, /aria-description="共 1 条等待回应会话"/)
  assert.match(html, /等待审批/)
  assert.doesNotMatch(markup(client()), /data-needs-reply/)
})

test('低频操作仅在更多菜单内出现，保留主要操作', () => {
  const html = markup(client())
  const menu = html.match(/<details class="dtw-board-more"[\s\S]*?<\/details>/)?.[0] ?? ''
  assert.match(menu, /阶段完成/)
  assert.match(menu, /已取消关注/)
  const header = html.slice(0, html.indexOf('</header>')).replace(menu, '')
  assert.doesNotMatch(header, /阶段完成|已取消关注/)
  for (const label of ['多选', '新建会话', '会话管理']) assert.ok(header.includes(label))
})

test('单条运行显示横条，两条运行或单条未读都进入三栏，暂时搁置不参与', () => {
  const board = { ...initialState(), entries: [entry('a'), entry('b'), entry('c', {columnId:'later'})] }
  const show = (a: SessionView['status'], b: SessionView['status']) => markup(client({board,sessions:[session('a',{status:a}),session('b',{status:b}),session('c',{status:'waiting'})]}))
  assert.match(show('running','idle'), /data-layout="compact"[\s\S]*data-strip="true"/)
  assert.match(show('running','running'), /data-layout="columns"/)
  assert.match(show('idle','unread'), /data-layout="columns"[\s\S]*查看结果/)
  assert.match(show('idle','waiting'), /data-layout="columns"[\s\S]*立即回应/)
  assert.doesNotMatch(show('idle','idle'), /data-dtw-pane=/)
})

test('关闭同步后仍展示手动待处理；状态排序不改分类，不丢失空闲或未知卡片', () => {
  for (const mirrorActivity of [true, false]) {
    const statuses = ['running','idle','unread','waiting','unknown'] as const
    const entries = statuses.map(id => entry(id, {columnId:'waiting'}))
    const board = { ...initialState(), entries, settings: { ...initialState().settings, mirrorActivity } }
    const html = markup(client({board,sessions:statuses.map(status => session(status,{status, completionFailed: status==='unread',activityDetail:status==='waiting'?'确认使用哪一项？':undefined}))}))
    assert.deepEqual([...html.matchAll(/data-dtw-pane="(\w+)"/g)].map(m => m[1]), ['waiting','unread','running','manual'])
    assert.match(html, /确认使用哪一项？/); assert.match(html, /查看异常/)
    for (const id of statuses) assert.equal(html.split(`data-dtw-session="${id}"`).length, 2)
    assert.ok(entries.every(row => row.columnId === 'waiting'))
  }
})

test('中间列按优先级展示待回应和运行中，关注原卡片不消失', () => {
  const html = markup(client({
    board: { ...initialState(), entries: [entry('run'), entry('wait'), entry('idle')] },
    sessions: [session('run', { status: 'running', title: '运行会话' }), session('wait', { status: 'waiting', title: '等待会话' }), session('idle', { title: '空闲会话' })],
  }))
  assert.match(html, /data-dtw-pane="running"/)
  assert.match(html, /data-dtw-pane="waiting"/)
  assert.match(html, /aria-labelledby="[^"]+-running"/)
  assert.match(html, /data-layout="columns"/)
  assert.ok(html.indexOf('data-dtw-pane="waiting"') < html.indexOf('data-dtw-pane="running"'))
  assert.match(html, /待我回应与实时动态/)
  assert.match(html, /立即回应/)
  assert.match(html, /查看进度/)
  assert.doesNotMatch(html, /dtw-activity-head/)
  assert.equal((html.match(/data-dtw-session="run"/g) ?? []).length, 2)
  assert.equal((html.match(/data-dtw-session="wait"/g) ?? []).length, 2)
  assert.equal((html.match(/data-dtw-session="idle"/g) ?? []).length, 1)
  assert.match(html, /data-dtw-mirrored="true"/)
  assert.doesNotMatch(html, /dtw-column-hint/)
  assert.doesNotMatch(html, /同步展示 · 原卡片仍在我的关注/)
  assert.doesNotMatch(html, /dtw-card-sync/)
  const mirroredCard = html.match(/data-dtw-mirrored="true"[\s\S]*?<\/article>/)?.[0] ?? ''
  assert.doesNotMatch(mirroredCard, /dtw-note-preview/)
  assert.match(html, /dtw-dot-running[^>]*><\/i><strong>1<\/strong>运行中/)
  const closed = markup(client({
    board: { ...initialState(), settings: { ...initialState().settings, mirrorActivity: false }, entries: [entry('run')] },
    sessions: [session('run', { status: 'running', title: '运行会话' })],
  }))
  assert.equal((closed.match(/data-dtw-session="run"/g) ?? []).length, 1)
  assert.doesNotMatch(closed, /data-dtw-mirrored/)
  assert.doesNotMatch(closed, /data-dtw-pane="running"/)
})

test('组头提供同列拖拽和上下排序按钮，未知工作区不可排序', () => {
  const state = client({ board: { ...initialState(), entries: [entry('a'), entry('b'), entry('missing')] }, sessions: [session('a'), session('b', { workspaceId: 'work-2', workspaceTitle: '研发工作区' })] })
  const html = markup(state)
  assert.match(html, /class="dtw-workspace-heading"[^>]*draggable="true"/)
  assert.match(html, /aria-label="上移「我的关注」中的「产品工作区」分组"/)
  assert.match(html, /aria-label="下移「我的关注」中的「产品工作区」分组"/)
  assert.match(html, /aria-label="上移「我的关注」中的「工作区待确认」分组"[^>]*disabled=""/)
  assert.doesNotMatch(html, /移动「我的关注」中的/)
})

test('排序快照兼顾自动待处理，分组或版本变化时拒绝旧拖拽', () => {
  const state = client({ board: { ...initialState(), revision: 2, entries: [entry('a'), entry('b', { columnId: 'waiting' })] }, sessions: [session('a', { status: 'waiting', workspaceTitle: 'A组' }), session('b', { workspaceId: 'work-2', workspaceTitle: 'B组' })] })
  const order = initialGroupOrder()
  const group = { columnId: 'waiting' as const, sourceId: 'work-1', workspaceIds: ['work-1', 'work-2'], expectedBoardRevision: 2, expectedOrderRevision: 0 }
  assert.equal(groupOrderStillCurrent(state, order, group), true)
  assert.equal(groupOrderStillCurrent({ ...state, board: { ...state.board, revision: 3 } }, order, group), false)
  assert.equal(groupOrderStillCurrent({ ...state, sessions: [session('a', { status: 'idle', workspaceTitle: 'A组' }), session('b', { workspaceId: 'work-2', workspaceTitle: 'B组' })] }, order, group), false)
  assert.equal(groupOrderStillCurrent({ ...state, connected: false }, order, group), false)
  assert.equal(groupOrderStillCurrent(state, { ...order, revision: 1 }, group), false)
})

test('恢复自定义分组顺序时保留未知工作区槽位，并按 ID 区分同名工作区', () => {
  const state = client({ board: { ...initialState(), entries: ['a', 'b', 'c', 'missing'].map(id => entry(id)) }, sessions: [session('a', { workspaceId: 'work-1', workspaceTitle: '同名' }), session('b', { workspaceId: 'work-2', workspaceTitle: '同名' }), session('c', { workspaceId: 'work-3', workspaceTitle: '另一工作区' })] })
  const groups = groupWorkspaces(getBoardRows(state)); const unknownIndex = groups.findIndex(group => !groupWorkspaceId(group))
  const ordered = orderWorkspaceGroups(groups, ['work-3', 'work-1'])
  assert.equal(ordered.findIndex(group => !groupWorkspaceId(group)), unknownIndex)
  assert.deepEqual(ordered.map(groupWorkspaceId).filter(Boolean), ['work-3', 'work-1', 'work-2'])
})

test('工作区按 ID 分组，重名不合并，缺失记录保留且组内顺序不变', () => {
  const state = client({ board: { ...initialState(), entries: ['a', 'b', 'c', 'missing'].map(id => entry(id)) }, sessions: [session('a'), session('b', { workspaceId: 'work-2' }), session('c')] })
  const groups = groupWorkspaces(getBoardRows(state))
  assert.equal(groups.length, 3)
  assert.deepEqual(groups.find(group => group.rows[0].entry.sessionId === 'a')?.rows.map(row => row.entry.sessionId), ['a', 'c'])
  assert.equal(groups.filter(group => group.title === '产品工作区').length, 2)
  assert.equal(groups.flatMap(group => group.rows).length, 4)
  const html = markup(state)
  assert.equal((html.match(/class="dtw-workspace-heading"/g) ?? []).length, 3)
  assert.doesNotMatch(html, /class="dtw-workspace"/)
  assert.equal(afterSessionId(groups.find(group => group.rows.length === 2)!.rows, 'a', 'other'), 'c')
})

test('目录未就绪时保留卡片，不误报会话丢失或运行状态', () => {
  const state = client({ board: { ...initialState(), entries: [entry('a')] }, runtimeReady: false })
  const [row] = getBoardRows(state)
  assert.equal(row.title, '会话资料待同步')
  assert.equal(row.status, 'unknown')
  assert.match(row.unavailableReason, /正在同步/)
  assert.equal(row.entry.columnId, 'focus')
  assert.doesNotMatch(markup(state), /暂时找不到原会话/)
})

test('目录就绪后缺失和已归档会话仍保留关注、备注与原分类', () => {
  const state = client({ board: { ...initialState(), entries: [entry('missing', { columnId: 'later', note: '之后回来确认' }), entry('archived', { columnId: 'waiting' })] }, sessions: [session('archived', { archived: true })] })
  const rows = getBoardRows(state)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].entry.note, '之后回来确认')
  assert.equal(rows[0].entry.columnId, 'later')
  assert.match(rows[0].unavailableReason, /暂时找不到/)
  assert.equal(rows[1].entry.columnId, 'waiting')
  assert.match(rows[1].unavailableReason, /已归档/)
})

test('运行状态变化只更新状态标记，不改变人工分类', () => {
  const board = { ...initialState(), entries: [entry('a', { columnId: 'later' })] }
  for (const status of ['running', 'waiting', 'unread', 'idle'] as const) {
    const [row] = getBoardRows(client({ board, sessions: [session('a', { status })] }))
    assert.equal(row.status, status)
    assert.equal(row.entry.columnId, 'later')
  }
  assert.equal(board.entries[0].version, 1)
})

test('标题、工作区、备注和运行状态支持组合搜索及精确工作区筛选', () => {
  const [row] = getBoardRows(client({ board: { ...initialState(), entries: [entry('a', { note: '确认交互方案' })] }, sessions: [session('a', { title: '关注看板 UI', status: 'waiting', waitingLabel: '等待审批' })] }))
  for (const query of ['关注看板', 'UI', '产品工作区', '交互方案', '等待回应', 'waiting', '审批', '看板   方案']) assert.equal(matchesRow(row, query), true, query)
  assert.equal(matchesRow(row, '看板', 'work-2'), false)
  assert.equal(matchesRow(row, '', 'work-1', 'waiting'), true)
  assert.equal(matchesRow(row, '', '', 'running'), false)
})

test('添加目录按会话 ID 去重，保留最新元数据并支持状态搜索', () => {
  const latest = session('a', { title: '最新标题', updatedAt: 20, status: 'running' })
  const sessions = uniqueSessions([latest, session('a', { title: '旧标题', updatedAt: 10 }), session('b', { updatedAt: 15 })])
  assert.deepEqual(sessions.map(item => item.id), ['a', 'b'])
  assert.equal(sessions[0].title, '最新标题')
  assert.equal(matchesSession(latest, '最新 运行中'), true)
  assert.equal(matchesSession(latest, '最新', 'other'), false)
  assert.equal(workspaceOptions(sessions).length, 1)
  const [row] = getBoardRows(client({ board: { ...initialState(), entries: [entry('a')] }, sessions: [latest, session('a', { updatedAt: 10 })] }))
  assert.equal(row.title, '最新标题')
})

test('已关注、子代理、归档、缺失和不可打开会话具有明确添加禁用原因', () => {
  assert.match(getAddDisabledReason(session('a'), new Set(['a'])), /已关注/)
  assert.match(getAddDisabledReason(session('a', { subagent: true }), new Set()), /子代理/)
  assert.match(getAddDisabledReason(session('a', { archived: true }), new Set()), /已归档/)
  assert.match(getAddDisabledReason(session('a', { missing: true }), new Set()), /不可用/)
  assert.match(getAddDisabledReason(session('a', { openable: false }), new Set()), /无法打开/)
  assert.equal(getAddDisabledReason(session('a'), new Set()), '')
})

test('列内排序锚点包含筛选隐藏卡片，排除拖动中的卡片', () => {
  const rows = getBoardRows(client({ board: { ...initialState(), entries: ['a', 'hidden', 'b', 'c'].map(id => entry(id)) } }))
  assert.equal(afterSessionId(rows, 'a', 'c'), 'hidden')
  assert.equal(afterSessionId(rows, 'b', 'hidden'), 'c')
  assert.equal(afterSessionId(rows, 'c', 'a'), undefined)
  assert.equal(afterSessionId(rows, 'unknown', 'a'), undefined)
})

test('空标题与无效时间可安全呈现', () => {
  const [row] = getBoardRows(client({ board: { ...initialState(), entries: [entry('a')] }, sessions: [session('a', { title: '  ', updatedAt: Number.MAX_VALUE })] }))
  assert.equal(row.title, '未命名会话')
  for (const value of [0, -1, NaN, Infinity, Number.MAX_VALUE]) assert.equal(formatUpdatedAt(value), '更新时间未知')
  assert.doesNotThrow(() => markup(client({ board: { ...initialState(), entries: [entry('a')] }, sessions: [session('a', { updatedAt: Number.MAX_VALUE })] })))
})

test('整理关注的随记归档入口独立于普通归档，空选时禁用，打开列表不生成摘要', () => {
  const rows = getBoardRows(client({ sessions: [session('a')], board: { ...initialState(), entries: [entry('a')] } }))
  const html = renderToStaticMarkup(createElement(OrganizeFocus, {
    rows, now: 2_000_000_000_000, revision: 1, disabled: false, busy: false, command: async () => false, close() {}, archive() {},
    summary: { auto: false, start: () => assert.fail('未提交不应启动摘要'), render: () => null, status: () => undefined },
  }))
  assert.match(html, /disabled="">存为随记并归档<\/button>/)
  assert.match(html, /disabled="">归档<\/button>/)
  const footer = html.slice(html.indexOf('<footer'))
  assert.deepEqual([...footer.matchAll(/>([^<>]+)<\/button>/g)].map(match => match[1]),
    ['继续关注', '暂时搁置', '阶段完成', '取消关注', '存为随记并归档', '归档'])
})

test('整理只收录对应范围内可用的空闲原卡，阶段完成与空闲分开，跳过置顶和待处理', () => {
  const day = 86_400_000, now = 100 * day
  const ids = ['recent','week','old','done','later','pinned','running','waiting','unread','bad']
  const entries = ids.map(id => entry(id, { columnId: id === 'done' ? 'completed' : id === 'later' ? 'later' : 'focus', pinned: id === 'pinned' ? true : undefined }))
  const sessions = ids.map(id => session(id, { updatedAt: now - (id === 'week' ? 7 : id === 'recent' ? 1 : 30) * day,
    status: id === 'running' || id === 'waiting' || id === 'unread' ? id : 'idle', openable: id !== 'bad' }))
  const rows = getBoardRows(client({ sessions, board: { ...initialState(), entries } }))
  const list = (scope: Parameters<typeof reviewCandidates>[1]) => reviewCandidates(rows, scope, now).map(row => row.entry.sessionId)
  assert.deepEqual(list('7'), ['old','week'])
  assert.deepEqual(list('30'), ['old'])
  assert.deepEqual(list('completed'), ['done'])
  assert.deepEqual(list('idle'), ['old','week','recent'])
  const focus = rows.filter(row => row.displayColumnId === 'focus')
  const shown = (days: '3' | '7' | '30') => workspacePreview(focus, days, now, () => false).map(row => row.entry.sessionId)
  assert.deepEqual(shown('3'), ['pinned','recent','running','waiting','unread'])
  assert.ok(shown('7').includes('week'))
  assert.ok(shown('30').includes('old'))
})

test('默认预览按活跃时间倒序，旧会话活跃后回到首位，等待回应不占名额', () => {
  const day = 86_400_000, now = 100 * day
  const ages = [0, 0, 0, 0, 0, 2.99, 6.99, 3, 7, 29.99, 30, 40]
  const sessions = ages.map((age, i) => session(String(i), { updatedAt: now - age * day }))
  const rows = getBoardRows(client({ board: { ...initialState(), entries: sessions.map(s => entry(s.id)) }, sessions }))
  const ids = () => workspacePreview(orderByActivity(rows), 'smart', now, () => false).map(r => r.entry.sessionId)
  assert.deepEqual(ids(), ['0','1','2','3','4'])
  sessions[11].updatedAt = now + 1000
  assert.deepEqual(ids(), ['11','0','1','2','3'])
  rows[10].status = 'waiting'
  assert.deepEqual(ids(), ['11','0','1','2','3','10'])
  assert.equal(rows[0].entry.sessionId, '0')
})

test('我的关注按更新时间取五条普通会话，保留人工顺序和全部重要卡片', () => {
  const ids = ['p', '4', '0', '1', '6', '2', '5', '3', 'running', 'waiting', 'unread']
  const state = client({ board: { ...initialState(), entries: ids.map(id => entry(id, id === 'p' ? { pinned: true } : {})) },
    sessions: ids.map(id => session(id, { updatedAt: Number(id) || 1, status: id === 'running' || id === 'waiting' || id === 'unread' ? id : 'idle' })) })
  const rows = getBoardRows(state).filter(row => !row.mirrored)
  const preview = () => focusPreview(rows).map(row => row.entry.sessionId)
  assert.deepEqual(preview(), ['p', '4', '6', '2', '5', '3', 'running', 'waiting', 'unread'])
  assert.equal(focusPreview(rows, id => id === '0').length, 10)
  rows.find(row => row.entry.sessionId === '0')!.status = 'running'
  assert.ok(preview().includes('0'))
  rows.find(row => row.entry.sessionId === '0')!.status = 'idle'
  assert.ok(!preview().includes('0'))
  assert.deepEqual(rows.map(row => row.entry.sessionId), ids)
})

test('平铺列表保留置顶，活动会话只显示一次', () => {
  const at = (n: number) => new Date(2026, 0, 2 - n, 23, 59).getTime()
  const now = new Date(2026, 0, 2, 0, 1).getTime()
  const sessions = [40, 31, 0, 1, 2, 3, 7, 8, 30, 31, 0].map((age, i) => session(String(i), { status: i < 2 ? 'running' : 'idle', updatedAt: i === 10 ? 0 : i === 2 ? now : at(age) }))
  const entries = sessions.map(({id}, i) => entry(id, i === 0 ? { pinned: true } : {}))
  const rows = getBoardRows(client({ sessions, board: { ...initialState(), entries } })).filter(row => !row.mirrored)
  const visible = workspacePreview(orderByActivity(rows), 'smart', now, () => false)
  assert.deepEqual(visible.map(row => row.entry.sessionId), ['0','2','3','4','5','6','1'])
})

test('我的关注卡片直接显示会话更新的本地日期和时分', () => {
  const updatedAt = new Date(2026, 11, 23, 15, 16).getTime()
  const html = markup(client({ sessions: [session('a', { updatedAt })], board: { ...initialState(), entries: [entry('a')] } }))
  assert.match(html, /<time class="dtw-card-updated"[^>]*>12\/23 15:16<\/time>/)
})

test('工作区弹窗按备注、标题和会话 ID 查找，排序始终置顶优先', () => {
  const entries = [entry('a', {note: '更新清单'}),entry('b'),entry('pin',{pinned:true})]
  const sessions = [session('a',{updatedAt:1, title:'标题2'}), session('b',{updatedAt:2, title:'标题1',status:'waiting'}),session('pin',{updatedAt:0})]
  const rows = getBoardRows(client({board:{...initialState(),entries}, sessions})).filter(row => !row.mirrored)
  const ids = (sort: Parameters<typeof workspaceList>[3], query='', status='') => workspaceList(rows,query,status,sort).map(row=>row.entry.sessionId)
  assert.deepEqual(ids('recent'), ['pin','b','a'])
  assert.deepEqual(ids('old'), ['pin','a','b'])
  assert.deepEqual(ids('manual'), ['pin','a','b'])
  assert.deepEqual(ids('title'), ['pin','b','a'])
  assert.deepEqual(ids('recent','标题 清单'), ['a'])
  assert.deepEqual(ids('recent','b','waiting'), ['b'])
  assert.deepEqual(ids('recent','清单','waiting'), [])
})

test('每组只显示五条及查看全部弹窗入口，无时间分类，其他列不受影响', () => {
  const sessions = Array.from({ length: 24 }, (_, i) => session(String(i), { workspaceId: String(Math.floor(i / 8)), updatedAt: i + 1 }))
  const entries = sessions.map(({ id }, i) => entry(id, { columnId: i < 16 ? 'focus' : 'waiting' }))
  const state = client({ sessions, board: { ...initialState(), entries } })
  const html = markup(state)
  assert.doesNotMatch(html, /dtw-time-section|dtw-focus-period|30 天以前/)
  assert.equal(html.match(/查看全部 8 条/g)?.length, 2)
  assert.equal(html.match(/dtw-ws-count/g)?.length, 2)
  assert.equal(html.match(/data-dtw-session="/g)?.length, 18)
  for (const group of groupWorkspaces(getBoardRows(state).filter(row => row.displayColumnId === 'focus'))) {
    assert.equal(workspacePreview(group.rows, 'preview', Date.now(), () => false).length, 5)
  }
})

test('只有我的关注存在工作区分组时才显示全部收起，与整列折叠分别控制', () => {
  assert.doesNotMatch(markup(client()), /dtw-fold-groups/)
  const html = markup(client({ board: { ...initialState(), entries: [entry('a'), entry('b', { columnId: 'waiting' })] }, sessions: [session('a'), session('b')] }))
  assert.equal(html.match(/dtw-fold-groups/g)?.length, 1)
  assert.match(html, /title="全部收起「我的关注」中的工作区分组">全部收起<\/button>/)
  assert.match(html, /aria-label="折叠「我的关注」"/)
})

test('零任务默认收起空中栏，设置入口收起配置项且不生成聊天输入框', () => {
  const html = markup(client())
  assert.match(html, /data-layout="compact"/)
  assert.doesNotMatch(html, /data-dtw-column="waiting"/)
  for (const title of ['我的任务工作台', '我的关注', '固定双栏', '固定三栏', '暂时搁置', '会话管理', '多选', '已取消关注', '设置']) assert.ok(html.includes(title), title)
  assert.match(html, /aria-label="打开工作台设置"/)
  assert.doesNotMatch(html, />聊天背景</)
  assert.doesNotMatch(html, /aria-label="自动纳入会话"|aria-label="查看使用帮助"/)
  assert.doesNotMatch(html, /role="switch"/)
  assert.doesNotMatch(html, /<textarea|发送消息|原生输入框示意|宿主侧边栏/)
})

test('会话标题与备注按文本转义，缺失会话的打开按钮禁用', () => {
  const state = client({ board: { ...initialState(), entries: [entry('a', { note: '<script>示例备注</script>' }), entry('missing')] }, sessions: [session('a', { title: '<img src=x onerror=alert(1)>' })] })
  const html = markup(state)
  assert.ok(html.includes('&lt;script&gt;示例备注&lt;/script&gt;'))
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'))
  assert.doesNotMatch(html, /<script>|<img src=x/)
  assert.match(html, /class="dtw-card-title dtw-open-button" disabled=""/)
  assert.match(html, /class="dtw-button dtw-card-open" disabled=""/)
  assert.match(html, /aria-label="打开对话：/)
})

test('统计项使用可键盘操作的筛选按钮，默认选中全部且零计数仍可点击', () => {
  const html = markup(client())
  assert.equal((html.match(/class="dtw-stat-filter"/g) ?? []).length, 5)
  assert.match(html, /aria-label="显示全部状态的已关注会话" aria-pressed="true"/)
  for (const label of ['运行中', '等待回应', '完成未读', '空闲']) {
    assert.ok(html.includes(`aria-label="筛选${label}会话" aria-pressed="false"`))
  }
})

test('顶部空闲统计仅计入已关注且状态确认为空闲的会话', () => {
  const html = markup(client({ board: { ...initialState(), entries: ['idle', 'running', 'missing'].map(id => entry(id)) }, sessions: [session('idle', { status: 'idle' }), session('running', { status: 'running' }), session('unwatched', { status: 'idle' })] }))
  assert.match(html, /dtw-dot-idle[^>]*><\/i><strong>1<\/strong>空闲/)
  const syncing = markup(client({ runtimeReady: false, board: { ...initialState(), entries: [entry('idle')] }, sessions: [session('idle', { status: 'idle' })] }))
  assert.match(syncing, /dtw-dot-idle[^>]*><\/i><strong>0<\/strong>空闲/)
})

test('保存与加载期间，提交、分类、备注和刷新按钮均显式禁用', () => {
  for (const flags of [{ saving: true }, { loading: true }]) {
    const html = markup(client({ ...flags, board: { ...initialState(), entries: [entry('a')] }, sessions: [session('a')] }))
    assert.doesNotMatch(html, /role="switch"/)
    assert.match(html, /aria-label="打开工作台设置"/)
    assert.match(html, /disabled="" aria-label="移到/)
    assert.match(html, /disabled=""[^>]*aria-label="添加备注/)
    assert.match(html, /aria-label="刷新看板"/)
    assert.match(html, /class="dtw-icon-button dtw-refresh"[^>]*disabled=""/)
  }
})
