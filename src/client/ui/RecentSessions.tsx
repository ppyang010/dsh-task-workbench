import { useEffect, useId, useRef, useState } from 'react'
import { RECENT_LIMITS, recentMinutes, type RecentControl, type ClientState, type SessionView } from '../../shared/model.ts'
import { sessionCopyText, writeSessionClipboard } from '../session-copy.tsx'
import { RenameAction, SessionOperations, StatusBadge } from './SessionCard.tsx'
import { Icon } from './Icons.tsx'
import { ReferenceButton } from '../reference-draft.tsx'
import { formatUpdatedAt, getAddDisabledReason } from './board-helpers.ts'

function elapsed(at: number, now: number) {
  const minutes = Math.floor((now - at) / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时前`
  return `${Math.floor(minutes / 1440)} 天前`
}

interface RecentProps {
  cardProgress?(id: string, title: string): React.ReactNode
  onArchive?(session: SessionView): void; onIdeaArchive?(session: SessionView): void
  onSuggestTitle?(session: SessionView): void; onBatchTitle?(id: string, ids: string[]): void
  undoTitle?(id: string): (() => void) | undefined
  control(request: RecentControl): void
  state: ClientState; watched: Set<string>; disabled: boolean
  onOpen(id: string): void; onAdd(id: string): void; onCollapse(collapsed: boolean): void
  onUnfollow(id: string): void; onRename(session: SessionView): void; onNotice(message: string): void
}

function RecentMenu({ session, actions, ids }: { session: SessionView; actions: RecentProps; ids: string[] }) {
  const { id, title } = session
  const followed = actions.watched.has(id)
  const reason = getAddDisabledReason(session, actions.watched)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const menuId = useId()
  useEffect(() => {
    const menu = panel.current!, button = trigger.current!
    // 原生浮层不会被窄屏横向滚动容器裁掉。
    menu.popover = 'auto'
    button.popoverTargetElement = menu
    const place = () => {
      if (!menu.matches(':popover-open')) return
      const rect = button.getBoundingClientRect()
      const above = rect.top > innerHeight - rect.bottom && rect.bottom + menu.scrollHeight + 12 > innerHeight
      menu.style.maxHeight = `${Math.max(0, (above ? rect.top : innerHeight - rect.bottom) - 12)}px`
      menu.style.left = `${Math.max(8, Math.min(rect.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 8))}px`
      menu.style.top = `${above ? rect.top - menu.offsetHeight - 4 : rect.bottom + 4}px`
    }
    const toggle = () => {
      const extra = menu.querySelector('details')
      if (extra && !menu.matches(':popover-open')) extra.open = false
      button.setAttribute('aria-expanded', String(menu.matches(':popover-open')))
      place()
    }
    menu.addEventListener('toggle', toggle)
    menu.querySelector('details')?.addEventListener('toggle', place)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      menu.removeEventListener('toggle', toggle)
      menu.querySelector('details')?.removeEventListener('toggle', place)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [])
  useEffect(() => { if (actions.disabled || actions.state.recent?.collapsed) panel.current?.hidePopover() }, [actions.disabled, actions.state.recent?.collapsed])
  const run = (action: () => void) => {
    panel.current?.hidePopover()
    trigger.current?.focus({ preventScroll: true })
    action()
  }
  const copy = async (withTitle: boolean) => {
    const ok = await writeSessionClipboard(withTitle ? sessionCopyText(id, title, session.number) : id).catch(() => false)
    actions.onNotice(ok ? (withTitle ? '已复制会话名称和 Session ID' : '已复制 Session ID') : '复制失败，请重试')
  }
  return <div className="dtw-card-menu" onClick={event => event.stopPropagation()}>
    <button type="button" ref={trigger} className="dtw-icon-button" disabled={actions.disabled} aria-label={`最近会话更多操作：${title}`} aria-controls={menuId} title="更多操作"><Icon name="more" /></button>
    <div ref={panel} id={menuId} className="dtw-card-menu-panel dtw-recent-menu">
      {actions.onSuggestTitle && !session.sidechat && <RenameAction title={title} disabled={actions.disabled || !session.openable} run={() => run(() => actions.onSuggestTitle?.(session))} />}
      <button type="button" disabled={actions.disabled || !actions.state.connected} title="仅移除这条访问记录，保留原对话和关注状态" onClick={() => run(() => actions.control({ type: 'remove', id }))}><Icon name="close" />从最近移除</button>
      {!followed && <button type="button" disabled={!!reason || !session.openable} title={reason} onClick={() => run(() => actions.onAdd(id))}><Icon name="plus" />加入我的关注</button>}
      <ReferenceButton id={id} title={title} disabled={actions.disabled || !session.openable} close={() => run(() => {})} />
      <div className="dtw-menu-copy">
        <button type="button" onClick={() => run(() => copy(false))}><Icon name="copy" />复制 ID</button>
        <button type="button" onClick={() => run(() => copy(true))}><Icon name="copy" />复制名称和 ID</button>
      </div>
      <SessionOperations autoSummary={!!actions.state.board.settings.autoCompleteSummary} title={title} unavailable={actions.disabled || !session.openable} batchDisabled={actions.disabled}
        sidechat={!!session.sidechat} run={run} onRename={() => actions.onRename(session)}
        onBatchTitle={actions.onBatchTitle && (() => actions.onBatchTitle?.(id, ids))} onUndoTitle={actions.undoTitle?.(id)}
        onArchive={actions.onArchive && (() => actions.onArchive?.(session))}
        onIdeaArchive={actions.onIdeaArchive && (() => actions.onIdeaArchive?.(session))} />
      {followed && <button type="button" className="dtw-menu-danger" onClick={() => run(() => actions.onUnfollow(id))}><Icon name="close" />取消关注</button>}
    </div>
  </div>
}

export function RecentSettings({ state, control }: Pick<RecentProps, 'state' | 'control'>) {
  return <section>
    <strong>最近会话</strong>
    <p>展开更多后，点击或滚动列表会重新计时。切换页面、最小化窗口后仍计时，到期恢复为 {RECENT_LIMITS.preview} 条。</p>
    <label>展开后自动收起时间　<select value={state.recent?.minutes ?? 5} disabled={!state.connected || !state.recent}
      onChange={event => {
        const minutes = recentMinutes.find(value => String(value) === event.target.value)
        if (minutes !== undefined) control({ type: 'duration', minutes })
      }}>
      {recentMinutes.map(value => <option key={value} value={value}>{value ? `${value} 分钟` : '永不收起'}</option>)}
    </select></label>
    {state.recentError && <p role="alert">最近会话设置同步失败，请重新打开工作台核对。</p>}
  </section>
}

export function RecentSessions(props: RecentProps) {
  const { state, disabled, onOpen, onCollapse } = props
  const listId = useId()
  const [now, setNow] = useState(Date.now)
  const { visits = [], collapsed = false } = state.recent ?? {}
  useEffect(() => {
    if (collapsed || !visits.length) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(timer)
  }, [collapsed, visits.length])
  const { control } = props
  const until = state.recent?.expandedUntil
  const lastScroll = useRef(0)
  useEffect(() => {
    const sync = () => {
      setNow(Date.now())
      if (!document.hidden && state.connected) control({ type: 'read' })
    }
    const timer = until && until > Date.now() ? setTimeout(sync, until - Date.now() + 1) : undefined
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('focus', sync)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('focus', sync)
    }
  }, [until, control, state.connected])
  const sessions = new Map(state.sessions.map(session => [session.id, session]))
  const available = visits.flatMap(({ id, at }) => {
    const session = sessions.get(id)
    return session && !session.archived && !session.missing && !session.subagent ? [{ session, at }] : []
  }).slice(0, RECENT_LIMITS.expanded)
  const canExpand = available.length > RECENT_LIMITS.preview
  const ids = available.map(({ session }) => session.id)
  const expanded = !collapsed && canExpand && until !== undefined && (!until || until > Date.now())
  const activity = () => {
    if (expanded && until && state.connected) control({ type: 'activity' })
  }
  // 连续滚动时限频，停止后再按最后一次滚动续时。
  useEffect(() => {
    const list = document.getElementById(listId)?.firstElementChild
    if (!list || !expanded || !until || !state.connected) return
    const end = () => { if (lastScroll.current) control({ type: 'activity' }); lastScroll.current = 0 }
    list.addEventListener('scrollend', end)
    return () => list.removeEventListener('scrollend', end)
  }, [listId, expanded, until, state.connected, control])
  const cards = available.slice(0, expanded ? RECENT_LIMITS.expanded : RECENT_LIMITS.preview).map(({ session, at }) => {
    const { id } = session
    const unavailable = disabled || !session.openable
    return <article key={id} className="dtw-card dtw-recent-card" data-dtw-status={session.status}
      onClick={event => { if (!unavailable && !(event.target as Element).closest('button')) onOpen(id) }}>
      <div className="dtw-card-head">
        <h3><button type="button" className="dtw-card-title dtw-open-button" disabled={unavailable} onClick={() => onOpen(id)}
          aria-label={`打开最近会话：${session.title}`} title={`${session.title} · ${session.workspaceTitle}`}>{session.title}</button></h3>
        <StatusBadge status={session.status} waitingLabel={session.waitingLabel} />
      </div>
      <footer className="dtw-card-actions">
        <div className="dtw-card-info">
          {props.cardProgress?.(id, session.title) || <>
          <time className="dtw-card-updated" title={`最近打开于 ${formatUpdatedAt(at)}`}>{elapsed(at, now)}</time>
          <span className="dtw-source" title={session.workspaceTitle}>{session.workspaceTitle}</span>
          </>}
        </div>
        <button type="button" className="dtw-button dtw-card-open" disabled={unavailable} onClick={() => onOpen(id)}
          aria-label={`打开最近对话：${session.title}`}><Icon name="arrow" />打开对话</button>
        <RecentMenu session={session} actions={props} ids={ids} />
      </footer>
    </article>
  })
  return <section className="dtw-recent" aria-label="最近会话">
    <header className="dtw-column-head">
      <h2>最近会话</h2><span className="dtw-column-count">{!collapsed && canExpand && !expanded ? `${cards.length} / ${available.length}` : available.length}</span>
      {!collapsed && canExpand && <button type="button" className="dtw-text-button dtw-recent-more" aria-controls={listId}
        disabled={!state.connected} aria-expanded={expanded} onClick={() => control({type:'expand', expanded:!expanded})}>{expanded ? '收起更多' : '展开更多'}<Icon name={expanded ? 'up' : 'down'} /></button>}
      <button type="button" className="dtw-icon-button dtw-recent-toggle" aria-expanded={!collapsed} aria-controls={listId}
        aria-label={collapsed ? '展开最近会话' : '收起最近会话'} title={collapsed ? '展开最近会话' : '收起最近会话'}
        disabled={!state.connected} onClick={() => onCollapse(!collapsed)}><Icon name={collapsed ? 'down' : 'up'} /></button>
    </header>
    {state.recentError && <p role="status">最近会话同步失败，请重新打开工作台。</p>}
    <div id={listId} hidden={collapsed}>{!collapsed && (cards.length ? <div key={String(expanded)} className="dtw-recent-list" data-expanded={expanded}
      onClickCapture={activity} onScroll={() => {
        if (Date.now() - lastScroll.current < 2000) return
        lastScroll.current = Date.now()
        activity()
      }}>{cards}</div> :
      <p>{state.runtimeReady ? '打开会话后，这里会显示最近访问的会话。' : '正在同步会话目录…'}</p>)}</div>
  </section>
}
