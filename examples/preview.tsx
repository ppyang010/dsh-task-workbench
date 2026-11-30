import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { WorkbenchPage } from '../src/client/ui/WorkbenchPage.tsx'
import { IdeaConversation } from '../src/client/idea-conversation.ts'
import { IdeasController } from '../src/client/ideas-controller.ts'
import { GroupOrderController } from '../src/client/group-order-controller.ts'
import { GroupOrderStore } from '../src/host/group-order-store.ts'
import { GROUP_ORDER_RPC, groupOrderStateSchema, initialGroupOrder, type GroupOrderState } from '../src/shared/group-order.ts'
import { IdeasStore } from '../src/host/ideas-store.ts'
import { completeSummary } from '../src/host/complete-summary.ts'
import { SummaryTasks } from '../src/host/summary-tasks.ts'
import { initialSummaryState, summaryStateSchema } from '../src/shared/summary-tasks.ts'
import { IDEAS_RPC, initialIdeasState, type IdeasState } from '../src/shared/ideas.ts'
import styles from '../src/client/ui/styles.css'
import { BoardController } from '../src/client/controller.ts'
import { WatchStore } from '../src/host/store.ts'
import { WorkbenchService } from '../src/host/service.ts'
import { initialState, type BoardState, type RuntimeSnapshot, type SessionView } from '../src/shared/model.ts'

// 此页只用于验证生产组件；目录和 RPC 均为本地合成数据，不连接真实 DSH。
const seed: Array<[string, string, string, SessionView['status']]> = [
  ['demo-1', '会话关注看板：需求与交互方案', '产品工作区', 'running'],
  ['demo-2', '侧栏体验优化与插件兼容', '插件实验室', 'running'],
  ['demo-3', '整理本周资料与阅读清单', '日常资料', 'unread'],
  ['demo-4', '新项目技术选型讨论', '个人项目', 'waiting'],
  ['demo-5', '产品发布说明与文案审核', '产品工作区', 'waiting'],
  ['demo-6', '周末旅行路线与预算', '日常资料', 'idle'],
  ['demo-7', '工作区目录整理与命名约定', '插件实验室', 'idle'],
  ['demo-8', '下月学习计划与书单', '日常资料', 'idle'],
]
const previewParams = new URLSearchParams(location.search)
const scenario = previewParams.get('scenario')
const groupOrderPreviewKey = previewParams.get('persistGroup') ? `dtw-preview-group-order-${previewParams.get('persistGroup')}` : ''
if (scenario === 'stress') for (let i = 9; i <= 32; i++) seed.push([`demo-${i}`, `滚动验证会话 ${i}：菜单与弹窗仍可操作`, '合成压力场景', 'idle'])
let board: BoardState = initialState()
const watched = scenario === 'focus-four' ? seed.slice(0, 4) : scenario === 'stress' ? seed : seed.slice(0, 6)
board.entries = watched.map((item, i) => ({ sessionId: item[0], columnId: scenario ? 'focus' : i < 3 ? 'focus' : i < 5 ? 'waiting' : 'later', note: scenario === 'focus-four' && i === 1 ? '这是一条用于验证长备注折叠的合成记录。'.repeat(18) : ['确认分类和入口，保留原有聊天方式。', '后台在跑，稍后回来查看结果。', '', '等我确认采用哪一种方案。', '先看看结果，再决定下一步。', '下周有空再继续。'][i] ?? '', source: i === 0 ? 'auto' : 'manual', addedAt: Date.now(), updatedAt: Date.now(), version: 1 }))
if (scenario === 'removed') {
  board.excludedSessionIds = ['demo-6', 'demo-7', 'demo-8', 'demo-missing']
  board.removedEntries = [{ entry: { ...board.entries.find(entry => entry.sessionId === 'demo-6')!, columnId: 'later' }, removedAt: Date.now() }]
  board.entries = board.entries.filter(entry => entry.sessionId !== 'demo-6')
}
const store = new WatchStore({ get: () => board, set: async value => { board = value } })
const services = { sessionQuery: { listSessions: async () => seed.map(item => ({ header: { id: item[0] }, formatStatus: 'current' })) }, workspaceRegistry: { archivedSessionIds: scenario === 'removed' ? ['demo-8'] : [] as string[], get: (workspaceId: string) => ({ sessionIds: seed.filter(item => item[2] === workspaceId).map(item => item[0]) }) } }
const service = new WorkbenchService(store, services)
let ideaData: IdeasState = initialIdeasState()
const ideaStore = new IdeasStore({ get: () => ideaData, set: async value => { ideaData = value } })
let groupOrderData: GroupOrderState = initialGroupOrder()
// 只供合成页面验证刷新；不访问或修改真实工作台存储。
if (groupOrderPreviewKey) {
  try { const parsed = groupOrderStateSchema.safeParse(JSON.parse(sessionStorage.getItem(groupOrderPreviewKey) ?? 'null')); if (parsed.success) groupOrderData = parsed.data } catch { /* 忽略失效的预览数据。 */ }
}
const groupOrderStore = new GroupOrderStore({ get: () => groupOrderData, set: async value => { groupOrderData = value; if (groupOrderPreviewKey) sessionStorage.setItem(groupOrderPreviewKey, JSON.stringify(value)) } })
const runtime: RuntimeSnapshot = { connected: true, ready: true, sessions: seed.map((item, i) => ({ id: item[0], title: item[1], workspaceId: item[2], workspaceTitle: item[2], updatedAt: Date.now() - i * 120000, status: item[3], archived: scenario === 'removed' && item[0] === 'demo-8', missing: false, subagent: false, openable: true, ...(item[3] === 'waiting' ? { waitingLabel: '等待回答' } : {}) })) }
const observers = new Set<() => void>()
const publish = () => { for (const listener of observers) listener() }
let failNext = false
const controller = new BoardController({ call: async (_channel, method, payload: any) => {
  await new Promise(resolve => setTimeout(resolve, 80))
  if (method.endsWith('/mutate') && failNext) { failNext = false; return { ok: true, value: { ok: false, error: { message: '模拟保存失败：草稿保留，请再次保存' } } } }
  try {
    await service.reconcileArchived()
    const value = method.endsWith('/mutate') ? await service.mutate(payload.args.request) : service.read()
    document.documentElement.dataset.demoRevision = String(value.revision)
    return { ok: true, value: { ok: true, value } }
  }
  catch (error) { return { ok: true, value: { ok: false, error: { message: error instanceof Error ? error.message : '示例操作失败' } } } }
} }, {
  snapshot: () => runtime,
  subscribe: listener => { observers.add(listener); return () => { observers.delete(listener) } },
  refresh: async () => { publish() },
  archive: async id => {
    await new Promise(resolve => setTimeout(resolve, 100))
    if (failNext) { failNext = false; throw new Error('模拟归档失败，请重试') }
    const session = runtime.sessions.find(s => s.id === id)!
    if (session.status === 'running' || session.status === 'waiting') throw new Error('会话仍有运行中的任务或活动，未归档；请结束后重试')
    services.workspaceRegistry.archivedSessionIds.push(id)
    session.archived = true; session.openable = false; publish()
  },
  rename: async (id, title) => {
    await new Promise(resolve => setTimeout(resolve, 150))
    if (failNext) { failNext = false; throw new Error('模拟改名失败：草稿保留，请再次保存') }
    runtime.sessions.find(s => s.id === id)!.title = title
    publish()
  },
  open: async id => { const result = document.querySelector('#demo-result')!; result.textContent = `已验证导航目标：${id}（仅合成会话，实际插件打开原会话页）`; result.setAttribute('data-opened', id) },
})
const summaryPreviewKey = 'dtw-preview-summary-tasks'
let summaries = initialSummaryState()
if (scenario === 'summary') {
  try {
    const parsed = summaryStateSchema.safeParse(JSON.parse(sessionStorage.getItem(summaryPreviewKey) ?? 'null'))
    if (parsed.success) summaries = parsed.data
  } catch { /* 忽略旧的合成数据。 */ }
}
const previewSummaries = new SummaryTasks({ get: () => summaries, set: async value => {
  if (scenario === 'summary') sessionStorage.setItem(summaryPreviewKey, JSON.stringify(value))
  summaries = value
} })
void previewSummaries.recover()
const ideasController = new IdeasController({ call: async (_channel, method, payload: any) => {
  await new Promise(resolve => setTimeout(resolve, 80))
  if (!method.startsWith(`${IDEAS_RPC}/`)) throw new Error('错误的点子服务')
  if (method.endsWith('/summaryTasks')) return { ok: true, value: { ok: true, value: previewSummaries.snapshot() } }
  if (method.endsWith('/startSummary') || method.endsWith('/startAutomaticSummary')) {
    const target = payload.args.target
    const automatic = method.endsWith('/startAutomaticSummary') && store.autoCompleteSummary
    const value = await previewSummaries.start(target, async () => {
      await new Promise(resolve => setTimeout(resolve, 1500))
      return { title: target.title, content: '## 讨论结论\n- 保存摘要后再归档原会话。', partial: false }
    }, () => {}, {
      enabled: () => automatic && store.autoCompleteSummary,
      run: async (task, signal) => completeSummary(task, ideaStore, {
        archivedSessionIds: services.workspaceRegistry.archivedSessionIds,
        archiveSession: async id => {
          const session = runtime.sessions.find(item => item.id === id)!
          if (session.status === 'running' || session.status === 'waiting') throw new Error('会话仍有活动')
          services.workspaceRegistry.archivedSessionIds.push(id)
          session.archived = true; session.openable = false; publish()
        },
      }, signal),
    })
    return { ok: true, value: { ok: true, value } }
  }
  if (method.endsWith('/finishSummary') || method.endsWith('/discardSummary')) return { ok: true, value: { ok: true, value: await previewSummaries.remove(payload.args.ideaId) } }
  if (method.endsWith('/mutate') && failNext) { failNext = false; return { ok: true, value: { ok: false, error: { message: '模拟保存失败：输入已保留，请重试' } } } }
  try {
    const value = method.endsWith('/mutate') ? await ideaStore.command(payload.args.request) : ideaStore.snapshot()
    return { ok: true, value: { ok: true, value } }
  } catch (error) { return { ok: true, value: { ok: false, error: { message: error instanceof Error ? error.message : '示例操作失败' } } } }
} })
const groupOrderController = new GroupOrderController({ call: async (_channel, method, payload: any) => {
  await new Promise(resolve => setTimeout(resolve, 80))
  if (!method.startsWith(`${GROUP_ORDER_RPC}/`)) throw new Error('错误的分组排序服务')
  if (method.endsWith('/mutate') && failNext) { failNext = false; return { ok: true, value: { ok: false, error: { message: '模拟排序保存失败，原顺序未改变' } } } }
  try {
    const value = method.endsWith('/mutate') ? await groupOrderStore.reorder(payload.args.request, { board: () => store.snapshot(), members: id => services.workspaceRegistry.get(id).sessionIds }) : groupOrderStore.snapshot()
    return { ok: true, value: { ok: true, value } }
  } catch (error) { return { ok: true, value: { ok: false, error: { message: error instanceof Error ? error.message : '示例操作失败' } } } }
} })
const sheet = document.createElement('style'); sheet.textContent = styles; document.head.append(sheet)
controller.start(); controller.activate()
const sandbox = document.createElement('div')
sandbox.style.cssText = 'padding:10px 24px;background:#ebf1ff;color:#526b9b;font:12px -apple-system,BlinkMacSystemFont,sans-serif;display:flex;gap:12px;align-items:center;flex-wrap:wrap;'
sandbox.innerHTML = '<strong>合成会话验证 · 生产组件</strong><span>不连接真实 DSH，刷新重置。</span><button id="demo-offline">模拟断线</button><button id="demo-turn">模拟新一轮</button><button id="demo-failure">下一次保存失败</button><button id="demo-dark">切换深色</button><button id="demo-attention">模拟等待与未读</button><button id="demo-resolve">模拟全部已处理</button><span id="demo-result" role="status"></span>'
document.body.prepend(sandbox)
document.querySelector('#demo-offline')!.addEventListener('click', () => { runtime.connected = !runtime.connected; document.querySelector('#demo-offline')!.textContent = runtime.connected ? '模拟断线' : '恢复连接'; publish() })
document.querySelector('#demo-attention')!.addEventListener('click', () => { for (const session of runtime.sessions) { session.status = session.id === 'demo-1' ? 'waiting' : 'unread'; if (session.status === 'waiting') session.waitingLabel = '等待回答'; else delete session.waitingLabel }; publish() })
document.querySelector('#demo-resolve')!.addEventListener('click', () => { for (const session of runtime.sessions) { session.status = 'idle'; delete session.waitingLabel }; publish() })
document.querySelector('#demo-failure')!.addEventListener('click', () => { failNext = true; document.querySelector('#demo-result')!.textContent = '下一次修改将模拟保存失败' })
document.querySelector('#demo-dark')!.addEventListener('click', () => { const dark = document.documentElement.dataset.theme !== 'dark'; document.documentElement.dataset.theme = dark ? 'dark' : 'light'; document.documentElement.style.colorScheme = dark ? 'dark' : 'light'; document.documentElement.style.setProperty('--dsw-bg', dark ? '#171c19' : '#f6f7f3'); document.documentElement.style.setProperty('--dsw-text-primary', dark ? '#e2e8de' : '#283226') })
document.querySelector('#demo-turn')!.addEventListener('click', async () => { const id = 'demo-7'; runtime.sessions.find(s => s.id === id)!.status = 'running'; publish(); await service.onSessionEvent({ id, header: { id } }, { type: 'turn/start' }); await controller.refresh(); document.querySelector('#demo-result')!.textContent = '已模拟 demo-7 开始新一轮' })
const discussionWorkspaces = [...new Set(seed.map(item => item[2]))].map(id => ({ id, title: id }))
let discussionCount = 0
const ideaConversation = new IdeaConversation({
  workspaces: () => ({ current: discussionWorkspaces[0].id, items: discussionWorkspaces }),
  create: async workspaceId => {
    const id = `demo-discussion-${++discussionCount}`
    runtime.sessions.push({ id, title: '点子讨论', workspaceId, workspaceTitle: workspaceId, updatedAt: Date.now(), status: 'idle', archived: false, missing: false, subagent: false, openable: true })
    publish()
    return { sessionId: id }
  },
  send: async (id, text, requestId) => {
    if (failNext) { failNext = false; throw new Error('模拟首条消息发送失败') }
    const result = document.querySelector<HTMLElement>('#demo-result')!
    result.dataset.discussionMessage = text
    result.dataset.discussionRequest = requestId
    result.dataset.discussionSession = id
  },
  open: async id => { document.querySelector<HTMLElement>('#demo-result')!.dataset.openedDiscussion = id },
}, ideasController)
createRoot(document.querySelector('#app')!).render(<WorkbenchPage board={controller} ideas={ideasController} groupOrder={groupOrderController} ideaConversation={ideaConversation} loadSentinels={async () => ({
  watches: [
    { sessionId: 'demo-1', id: 'watch-1', kind: 'file', target: 'report.md', pattern: '已完成', note: '报告生成提醒', live: true, lastState: '文件已更新', fireCount: 1 },
    { sessionId: 'demo-2', id: 'watch-1', kind: 'session', target: 'demo-3', note: '等待会话结束', live: false, fireCount: 0 },
  ],
  recentFires: [{ sessionId: 'demo-1', id: 'watch-1', at: new Date().toISOString(), summary: '报告已生成' }],
})} onNewSession={async workspaceId => {
  await new Promise(resolve => setTimeout(resolve, 200))
  if (failNext) { failNext = false; throw new Error('模拟打开新会话失败') }
  const result = document.querySelector('#demo-result')!
  result.setAttribute('data-new-session', 'true')
  result.setAttribute('data-new-workspace', workspaceId ?? 'current')
}} />)
