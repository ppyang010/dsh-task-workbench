import * as React from 'react'
import { createPortal } from 'react-dom'
import type { BoardControllerFace } from '../shared/model.ts'
import type { Source } from './runtime.ts'
import { TitleDialog } from './ui/TitleDialog.tsx'

export const HEADER_SLOT = 'conversation.session.header.actions'
// 复用入口 ID，通过宿主优先级覆盖显示；注册本身不依赖旧插件存在。
export const HEADER_OPTIONS = { name: HEADER_SLOT, id: 'personal-workbench', order: 11, priority: -10 } as const

export function registerRenameEntry(slots: any, controller: BoardControllerFace, selection: Source<{ sessionId?: string }>) {
  const subscribe = (notify: () => void) => selection.subscribe(notify)
  const current = () => selection.getSnapshot().sessionId
  function RenameEntry() {
    const id = React.useSyncExternalStore(subscribe, current, current)
    const state = React.useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot)
    const [target, setTarget] = React.useState<{ id: string; title: string }>()
    const panel = React.useRef<HTMLDivElement>(null)
    const menuId = React.useId()
    const seat = React.useCallback((node: HTMLDivElement | null) => {
      // 仅通知侧聊插件重新查找挂载点，事件本身不执行任何会话操作。
      const doc = node?.ownerDocument ?? document
      queueMicrotask(() => doc.dispatchEvent(new Event('dtw:header-actions-changed')))
    }, [])
    const session = state.sessions.find(item => item.id === id)
    React.useEffect(() => { setTarget(previous => previous?.id === id ? previous : undefined) }, [id])
    if (!id || !session || session.sidechat || session.subagent || !controller.titleModel || !controller.suggestTitle) return null
    const busy = state.loading || state.saving
    const disabled = busy || !state.connected || !state.runtimeReady || !session.openable
    return <>
      <button type="button" className="dtw-header-entry dtw-header-more" title="更多会话操作" aria-label="更多会话操作" aria-haspopup="dialog" aria-controls={menuId}
        ref={button => { button?.setAttribute('popovertarget', menuId) }} onClick={event => {
          const rect = event.currentTarget.getBoundingClientRect()
          if (!panel.current) return
          panel.current.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - 232))}px`
          panel.current.style.top = `${rect.bottom + 6}px`
        }}>
        <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="4" cy="10" r="1.6"/><circle cx="10" cy="10" r="1.6"/><circle cx="16" cy="10" r="1.6"/></svg>
      </button>
      <div key={id} ref={panel} id={menuId} {...{popover:'auto'}} role="dialog" aria-label="更多会话操作" className="dtw-header-actions-popup">
        <button type="button" disabled={disabled} onClick={() => {
          panel.current?.hidePopover()
          if (current() !== id) return
          controller.clearError(); setTarget({id, title: session.title})
        }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true"><path d="M4 16 16 4l4 4L8 20H4zM13 7l4 4" /></svg>AI 智能重命名
        </button>
        <div ref={seat} data-dtw-side-actions={id} />
      </div>
      {target?.id === id && createPortal(<div className="dtw-root dtw-header-rename-layer" tabIndex={-1}>
        <TitleDialog key={id} controller={controller} sessionId={id} original={target.title} busy={busy} disabled={disabled} error={state.error}
          onClose={() => setTarget(undefined)} onSave={async title => {
            if (current() === id && await controller.renameSession(id, title, target.title)) setTarget(previous => previous === target ? undefined : previous)
          }} />
      </div>, document.body)}
    </>
  }
  return slots.inject(HEADER_SLOT, () => slots.register({ name: HEADER_SLOT, id: 'dtw-header-rename', order: 15 }, RenameEntry))
}

export function registerHeaderEntry(slots: any, openWorkbench: () => void): () => void {
  const HeaderEntry = () => <button type="button" className="dtw-header-entry" title="打开我的任务工作台" aria-label="打开我的任务工作台" onClick={openWorkbench}>
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16m6-16v16"/></svg>
    <span>工作台</span>
  </button>
  return slots.inject(HEADER_SLOT, () => slots.register(HEADER_OPTIONS, HeaderEntry))
}
