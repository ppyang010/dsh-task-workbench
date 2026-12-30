import { NumberDirectory } from './numbers.ts'
import * as React from 'react'
import { PANEL_ID } from '../shared/model.ts'
import { BoardController } from './controller.ts'
import { createRuntime, openNewSessionPage } from './runtime.ts'
import { createIdeaConversation } from './idea-conversation.ts'
import { IdeasController } from './ideas-controller.ts'
import { GroupOrderController } from './group-order-controller.ts'
import { WorkbenchPage } from './ui/WorkbenchPage.tsx'
import { registerHeaderEntry, registerRenameEntry } from './header-entry.tsx'
import { registerOutline } from './ui/Outline.tsx'
import { installDiagrams } from './ui/Mermaid.tsx'
import { TurnActions } from './turn-actions.ts'
import { installReadingMemory } from './reading-memory.ts'
import { registerSessionCopy } from './session-copy.tsx'
import { createReferenceDraft, ReferenceContext, registerReferenceMenu } from './reference-draft.tsx'
import { registerWorkspaceModels } from './ui/DefaultModelSettings.tsx'
import { installChatBackground } from './chat-background.ts'
import { installChatAvatars } from './chat-avatars.ts'
import { installChatMarkers } from './chat-markers.ts'
import styles from './ui/styles.css'

export const name = 'ppyang010-task-workbench/client'
export const inject = ['slots', 'connection', 'sessions', 'workspaces', 'uiSession', 'uiSession.sessionStatus', 'uiWorkspace', 'layout']
export function apply(ctx: any): void {
  try {
    const ideas = new IdeasController(ctx.get('connection').rpc)
    const ideaConversation = createIdeaConversation(ctx, ideas)
    const numbers = new NumberDirectory(ctx.get('connection').rpc)
    const controller = new BoardController(ctx.get('connection').rpc, createRuntime(ctx), () => ideaConversation.workspaces(), numbers)
    const groupOrder = new GroupOrderController(ctx.get('connection').rpc)
    const sheet = document.createElement('style')
    sheet.dataset.dshTaskWorkbench = ''
    sheet.textContent = styles
    document.head.append(sheet)
    const disposers: Array<() => void> = [() => sheet.remove(), controller.start(), () => ideas.dispose(), () => groupOrder.dispose()]
    disposers.push(installChatBackground(controller))
    disposers.push(installChatAvatars(controller))
    disposers.push(installChatMarkers(controller))
    const turns = new TurnActions(ctx.get('connection').rpc, ideas)
    disposers.push(turns.install())
    disposers.push(installReadingMemory(ctx))
    const slots = ctx.get('slots')
    disposers.push(() => numbers.dispose())
    try { disposers.push(installDiagrams(slots, ctx.get('connection').rpc)) }
    catch { console.warn('[dsh-task-workbench] 当前宿主未提供 Mermaid 围栏，保留原始代码') }
    let locateRequest: { sessionId: string } | undefined
    const locateListeners = new Set<() => void>()
    const subscribeLocate = (listener: () => void) => {
      locateListeners.add(listener)
      return () => { locateListeners.delete(listener) }
    }
    const getLocateRequest = () => locateRequest
    const finishLocate = (request: { sessionId: string }) => {
      if (locateRequest !== request) return
      locateRequest = undefined
      for (const listener of locateListeners) listener()
    }
    const reference = createReferenceDraft(ctx, numbers.get)
    const Page = () => {
      const request = React.useSyncExternalStore(subscribeLocate, getLocateRequest)
      React.useEffect(() => controller.activate(), [])
      return <ReferenceContext.Provider value={reference}><WorkbenchPage board={controller} ideas={ideas} groupOrder={groupOrder} ideaConversation={ideaConversation} locateRequest={request} onLocated={finishLocate}
        onNewSession={workspaceId => openNewSessionPage(ctx, workspaceId)} onOpenMonitor={() => ctx.get('layout').selectPanel('sentinel')} /></ReferenceContext.Provider>
    }
    const Icon = ({ size = 17 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16m6-16v16"/></svg>
    try {
      disposers.push(slots.inject('main', () => slots.register({ name: 'main', key: PANEL_ID }, Page)))
      disposers.push(slots.inject('sidebar.panellist', () => slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 12, label: '我的任务工作台' }, Icon)))
    } catch (error) { for (const dispose of disposers.reverse()) dispose(); throw error }
    // 顶部入口单独挂载，旧宿主没有此槽位时保留侧边栏与看板。
    try {
      disposers.push(registerHeaderEntry(slots, () => {
        const sessionId = ctx.get('uiWorkspace').selection.getSnapshot().sessionId
        locateRequest = sessionId ? { sessionId } : undefined
        ctx.get('layout').selectPanel(PANEL_ID)
        for (const listener of locateListeners) listener()
      }))
    }
    catch { console.warn('[dsh-task-workbench] 顶部工作台入口不可用，请从侧边栏打开') }
    try { disposers.push(registerRenameEntry(slots, controller, ctx.get('uiWorkspace').selection)) }
    catch { console.warn('[dsh-task-workbench] 会话顶部改名入口不可用，可从卡片菜单打开') }
    // 右侧栏可独立加载或卸载，缺少该服务时不影响工作台和随记。
    ctx.inject(['sidebarRightTabs', 'sidebarRight'], (sidebar: any) => {
      sidebar.effect(() => registerOutline(sidebar, turns), '工作台会话大纲')
    })
    // 新宿主提供会话上下文菜单；旧宿主继续使用原生复制，不影响看板。
    try {
      const menus = ctx.get('contextMenus')
      if (menus) {
        disposers.push(registerSessionCopy(menus, undefined, numbers.get, id => controller.getSnapshot().sessions.find(s => s.id === id)?.title))
        for (const target of ['session', 'sessionHeader'] as const) disposers.push(registerReferenceMenu(menus, target, reference))
      }
    } catch { console.warn('[dsh-task-workbench] 复制名称菜单不可用，保留原生复制') }
    try {
      const menus = ctx.get('contextMenus')
      if (menus) disposers.push(registerWorkspaceModels(menus, slots, controller))
    } catch { console.warn('[dsh-task-workbench] 请从工作台设置选择工作区默认模型') }
    ctx.effect(() => () => { for (const dispose of disposers.reverse()) dispose() })
  } catch {
    // 客户端插件挂载失败不阻断 DSH 本身启动，控制台保留可定位的标识。
    console.error('[dsh-task-workbench] 我的关注挂载失败，请检查 DSH 版本及所需服务')
  }
}
