import { createContext, useContext, useState } from 'react'
import { sessionCopyText } from './session-copy.tsx'
import type { RuntimeContext, SessionList, WorkspaceList } from './runtime.ts'
import { Icon } from './ui/Icons.tsx'

export const referenceLabel = '引用到新对话'
type Target = { sessionId: string; displayTitle?: string }
type CreateReference = (source: Target) => Promise<void>
export const ReferenceContext = createContext<CreateReference | null>(null)

/** 每次显式新建，避免复用有草稿的空会话。目标只由点击时捕获的 ID 决定。 */
export function createReferenceDraft(ctx: RuntimeContext, numberOf?: (id: string) => number | undefined): CreateReference {
  let pending = false
  return async ({ sessionId, displayTitle }) => {
    if (pending) return
    pending = true
    let created = false
    try {
      const sessions = ctx.get('sessions')
      const nav = ctx.get('uiWorkspace')
      const input = ctx.get('conversation')?.input
      const catalog: WorkspaceList = ctx.get('workspaces').list.getSnapshot()
      const list: SessionList = sessions.list.getSnapshot()
      const source = list.byId[sessionId]
      const workspace = catalog.items.find(item => item.sessionIds.includes(sessionId))
      if (!sessionId || !source || !workspace || catalog.phase !== 'ready' || list.phase !== 'ready' || catalog.archivedSessionIds.includes(sessionId)) throw new Error('原会话或所属工作区不可用，请刷新后重试')
      if (!input?.requestDraftInitialization || !sessions.create || !sessions.using || !nav.openSession) throw new Error('当前版本暂不支持预填新对话')
      const prompt = sessionCopyText(sessionId, source.title?.trim() || displayTitle?.trim() || source.displayTitle || '未命名会话', numberOf?.(sessionId))
      const result = await sessions.create({ workspaceId: workspace.workspaceId })
      const id = typeof result === 'string' ? result : result?.ok ? result.value.sessionId : undefined
      if (!id || id === sessionId || Object.hasOwn(list.byId, id)) throw new Error('未获得独立的新会话，已停止填入')
      created = true
      await sessions.using(id, { source: 'workspaceOperation' }, async ({ binding }: { binding: { sessionId: string } }) => {
        if (binding.sessionId !== id) throw new Error('会话绑定不匹配')
        const applied = input.requestDraftInitialization(binding, { prompt, whenDraftExists: 'keep' })
        if (applied !== 'applied') throw new Error('无法填入草稿')
        await nav.openSession(id)
      })
    } catch (error) {
      const text = created ? '已创建新对话，但未能完成预填或打开，请检查会话列表。原草稿已保留。'
        : error instanceof Error && /^(原会话|当前版本|未获得)/.test(error.message) ? error.message : '无法创建引用对话，请检查工作区和连接状态'
      const menus = ctx.get('contextMenus')
      if (menus?.notify) menus.notify(text, false)
      else window.alert(text)
    } finally { pending = false }
  }
}

export function registerReferenceMenu(menus: any, target: 'session' | 'sessionHeader', create: CreateReference) {
  return menus.register({ id: `ppyang-task-workbench.reference-${target}`, target, order: target === 'session' ? 301 : 201,
    resolve: ({ sessionId, displayTitle }: Target) => sessionId ? [{ id: 'reference-draft', label: referenceLabel,
      icon: { key: 'workspace.fork' }, run: () => create({ sessionId, displayTitle }) }] : [],
  })
}

export function ReferenceButton({ id, title, disabled, close, inline }: { id: string; title: string; disabled: boolean; close?: () => void; inline?: boolean }) {
  const create = useContext(ReferenceContext)
  const [busy, setBusy] = useState(false)
  if (!create) return null
  return <button type="button" className={inline ? 'dtw-text-button' : undefined} title="新建同工作区对话，只填入来源名称和 ID，不发送" disabled={disabled || busy}
    onClick={() => { close?.(); setBusy(true); void create({ sessionId: id, displayTitle: title }).finally(() => setBusy(false)) }}>
    <Icon name="link" />{busy ? '新建中…' : referenceLabel}
  </button>
}
