import { useEffect, useId, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { positionCardMenu } from './card-menu-position.ts'
import { ReferenceButton } from '../reference-draft.tsx'
import { activityAction } from './adaptive.ts'
import { cardActions, COLUMNS, STATUS_LABELS, type CardAction, type ColumnId, type RuntimeStatus } from '../../shared/model.js'
import { Icon } from './Icons.js'
import { formatUpdatedAt, type BoardRow } from './board-helpers.js'
import { sessionCopyText, writeSessionClipboard } from '../session-copy.js'

export function StatusBadge({ status, waitingLabel }: { status: RuntimeStatus; waitingLabel?: string }) {
  return <span className={`dtw-status dtw-status-${status}`} title={waitingLabel || STATUS_LABELS[status]}><i aria-hidden="true" />{waitingLabel || STATUS_LABELS[status]}</span>
}

export interface NoteDraft { text: string; expectedVersion: number }
type SessionActions = Pick<SessionCardProps, 'onRename' | 'onBatchTitle' | 'onUndoTitle' | 'onArchive' | 'onIdeaArchive'>

export function RenameAction({ title, disabled, run }: {title: string; disabled: boolean; run: () => void}) {
  return <button type="button" className="dtw-menu-rename" disabled={disabled} aria-haspopup="dialog"
    title="AI 智能重命名" aria-label={`AI 智能重命名：${title}`} onClick={event => { event.stopPropagation(); run() }}>
    <Icon name="edit" />AI 智能重命名
  </button>
}

export function SessionOperations({ title, unavailable, sidechat, batchDisabled, editNote, hasNote, run,
  autoSummary, onArchive, onIdeaArchive, onRename, onBatchTitle, onUndoTitle }: SessionActions & {
  autoSummary?: boolean
  title: string; unavailable: boolean; sidechat: boolean; batchDisabled: boolean
  editNote?(): void; hasNote?: boolean; run(action: () => void): void
}) {
  return <>
    {onIdeaArchive && <button type="button" disabled={unavailable} onClick={() => run(onIdeaArchive)} title={autoSummary ? '后台生成摘要，随记保存成功后自动归档原会话' : '将当前对话文字交给 AI 生成摘要，确认后保存并归档'}><Icon name="folder" />存为随记并归档</button>}
    <button type="button" disabled={unavailable || !onArchive} onClick={() => run(() => onArchive?.())} aria-label={`归档会话：${title}`} title="调用 DSH 原生归档；运行中的活动不会被强制停止"><Icon name="folder" />归档会话</button>
    <details className="dtw-card-extra"><summary>{editNote ? '备注与改名' : '改名'}</summary>
      {editNote && <button type="button" disabled={batchDisabled} onClick={editNote} aria-label={`${hasNote ? '编辑' : '添加'}备注：${title}`}><Icon name="edit" />{hasNote ? '编辑备注' : '添加备注'}</button>}
      <button type="button" disabled={unavailable || sidechat} onClick={() => run(onRename)} aria-label={`修改会话名：${title}`}><Icon name="edit" />修改会话名</button>
      {onBatchTitle && <button type="button" disabled={batchDisabled} onClick={() => run(onBatchTitle)}><Icon name="edit" />批量智能重命名</button>}
      {onUndoTitle && <button type="button" disabled={unavailable} onClick={() => run(onUndoTitle)}><Icon name="edit" />撤销智能重命名</button>}
    </details>
  </>
}

export interface SessionCardProps {
  progress?: ReactNode
  autoSummary?: boolean
  activity?: boolean
  selecting?: boolean
  selected?: boolean
  onSelect?: () => void
  draft: NoteDraft | null
  setDraft: (draft: NoteDraft | null) => void
  row: BoardRow
  range?: { first: BoardRow; last: BoardRow }
  onOrder: (action: CardAction) => void
  busy: boolean
  opening: boolean
  dragging: boolean
  dropBefore: boolean
  dropAfter: boolean
  onOpen: () => void
  onRename: () => void
  onSuggestTitle?: () => void
  onBatchTitle?: () => void
  onUndoTitle?: () => void
  onArchive?: () => void
  onIdeaArchive?: () => void
  onUnfollow: () => void
  onMove: (columnId: ColumnId, beforeSessionId?: string) => void
  onNote: (note: string, version: number) => Promise<boolean>
  onDragStart: (event: DragEvent<HTMLElement>) => void
  onDragEnd: () => void
  onNotice: (message: string) => void
}

function ObservedTime({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - since) / 1000))
  return <span className="dtw-elapsed" title="本窗口连续观察到的运行时间，不含更早的执行时间">已观察 {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>
}

export function SessionCard({ progress, autoSummary, activity, selecting = false, selected = false, onSelect, draft, setDraft, row, range, onOrder, busy, opening, dragging, dropBefore, dropAfter, onOpen, onRename, onSuggestTitle, onBatchTitle, onUndoTitle, onArchive, onIdeaArchive, onUnfollow, onMove, onNote, onDragStart, onDragEnd, onNotice }: SessionCardProps) {
  const action = activity ? activityAction(row) : '打开对话'
  const detail = !activity ? undefined : row.status === 'waiting' ? row.session?.activityDetail || row.session?.waitingLabel || '打开会话查看待确认事项'
    : row.status === 'unread' ? (row.session?.completionFailed ? '本轮执行失败，请查看异常详情' : '有未读的执行结果') : undefined
  const updatedAt = row.session?.updatedAt ?? 0
  const stamp = updatedAt > 0 ? new Date(updatedAt).toJSON() : null
  const pinAction = row.entry.pinned ? 'unpin' : 'pin'
  const suggest = row.session?.subagent || row.session?.sidechat || row.entry.source === 'sidechat' ? undefined : onSuggestTitle
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const noteId = useId()
  const textArea = useRef<HTMLTextAreaElement>(null)
  const noteText = useRef<HTMLParagraphElement>(null)
  const menu = useRef<HTMLDetailsElement>(null)
  const menuTrigger = useRef<HTMLElement>(null)
  const title = useRef<HTMLButtonElement>(null)
  const editing = draft !== null
  const disabled = busy || editing || selecting
  const moveDisabled = disabled || row.mirrored
  const changedElsewhere = draft !== null && draft.expectedVersion !== row.entry.version

  const closeMenu = (restoreFocus = false) => {
    if (menu.current) menu.current.open = false
    setMenuOpen(false)
    if (restoreFocus) menuTrigger.current?.focus()
  }
  useEffect(() => {
    if (editing) textArea.current?.focus()
  }, [editing])
  useEffect(() => {
    if (expanded || editing || !noteText.current) return
    const node = noteText.current
    const measure = () => setOverflowing(node.scrollHeight > node.clientHeight + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [row.entry.note, expanded, editing])
  useEffect(() => {
    if (!menuOpen || !menu.current) return
    const element = menu.current
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !element.contains(event.target)) closeMenu() }
    element.ownerDocument.addEventListener('pointerdown', outside)
    return () => element.ownerDocument.removeEventListener('pointerdown', outside)
  }, [menuOpen])
  useEffect(() => { if (disabled) closeMenu() }, [disabled])

  useEffect(() => {
    if (!menuOpen || !menu.current?.open) return
    const panel = menu.current?.querySelector<HTMLElement>('.dtw-card-menu-panel')
    const trigger = menuTrigger.current
    if (!panel || !trigger) return
    return positionCardMenu(panel, trigger, closeMenu)
  }, [menuOpen])

  const editNote = () => {
    closeMenu()
    setDraft({ text: row.entry.note, expectedVersion: row.entry.version })
  }
  const finishEditing = () => { setDraft(null); title.current?.focus() }
  const menuAction = (action: () => void) => { closeMenu(true); action() }
  const copySession = (includeName: boolean) => {
    const text = includeName ? sessionCopyText(row.entry.sessionId, row.title, row.session?.number) : row.entry.sessionId
    void (async () => {
      let ok = false
      try { ok = await writeSessionClipboard(text) } catch { /* 写入异常按失败提示。 */ }
      onNotice(ok ? (includeName ? (text.includes('\n') ? '已复制会话名称和 Session ID' : '已复制 Session ID（会话名称为空）') : '已复制 Session ID') : '复制失败，请重试')
    })()
  }

  return <article
    className={`dtw-card ${dragging ? 'dtw-card-dragging' : ''} ${dropBefore ? 'dtw-card-drop-before' : ''} ${dropAfter ? 'dtw-card-drop-after' : ''}`}
    data-dtw-selected={selecting && selected ? true : undefined}
    data-dtw-session={row.entry.sessionId}
    data-dtw-status={row.status}
    data-dtw-mirrored={row.mirrored ? true : undefined}
    data-activity-card={activity || undefined}
    draggable={!disabled && !menuOpen && !row.mirrored}
    onDragStart={onDragStart}
    onDragEnd={onDragEnd}
    aria-label={row.title}
    tabIndex={-1}
  >
    <div className="dtw-card-head">
      {selecting && <input type="checkbox" className="dtw-card-checkbox" checked={selected} disabled={busy} onChange={onSelect} aria-label={`选择会话：${row.title}`} />}
      <span className="dtw-drag-handle" aria-hidden="true" title="拖动调整分类和顺序"><Icon name="grip" /></span>
      {!row.mirrored && row.entry.pinned && <span className="dtw-pin-label" title="已固定在本组普通卡片之前">置顶</span>}
      <h3><button ref={title} type="button" className="dtw-card-title dtw-open-button" disabled={disabled || opening || !!row.unavailableReason} onClick={onOpen} aria-label={`打开原对话：${row.title}`} title={row.unavailableReason || (editing ? '先保存或取消备注' : row.title)}>{opening ? '正在打开…' : row.title}</button></h3>
      {(row.entry.source === 'sidechat' || row.session?.sidechat) && <span className="dtw-sidechat-label">侧聊</span>}
      <StatusBadge status={row.status} waitingLabel={row.session?.waitingLabel} />
    </div>
    {detail && <p className="dtw-activity-detail" title={detail}>{detail}</p>}
    {!row.mirrored && draft ? <form className="dtw-note-editor" onSubmit={event => {
      event.preventDefault()
      if (busy || changedElsewhere) return
      void (async () => { if (await onNote(draft.text, draft.expectedVersion)) finishEditing() })()
    }}>
      <label htmlFor={noteId}>关注备注</label>
      <textarea id={noteId} ref={textArea} value={draft.text} maxLength={2000} rows={4} disabled={busy} onChange={event => setDraft({ ...draft, text: event.target.value })} placeholder="记下下次回来要处理的事…" onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape' && !busy) { event.preventDefault(); finishEditing() } }} />
      <div className="dtw-note-count">{draft.text.length} / 2000</div>
      {changedElsewhere && <div className="dtw-inline-warning" role="status"><p>这条关注记录已在别处更新。草稿已保留，确认最新备注后再保存。</p><details><summary>查看最新备注</summary><p>{row.entry.note || '暂无备注'}</p></details><button className="dtw-text-button" type="button" disabled={busy} onClick={() => setDraft({ ...draft, expectedVersion: row.entry.version })}>保留草稿，使用最新版本</button></div>}
      <div className="dtw-note-actions"><button type="button" className="dtw-button dtw-button-small" disabled={busy} onClick={finishEditing}>取消</button><button type="submit" className="dtw-button dtw-button-primary dtw-button-small" disabled={busy || changedElsewhere}>{busy ? '保存中…' : '保存备注'}</button></div>
    </form> : !row.mirrored && row.entry.note ? <div className={`dtw-note-preview ${expanded ? 'is-expanded' : ''}`}>
      <p className="dtw-note-text" ref={noteText} id={noteId}>{row.entry.note}</p>
      {(overflowing || expanded) && <button type="button" className="dtw-icon-button dtw-note-expand" aria-expanded={expanded} aria-controls={noteId} aria-label={`${expanded ? '收起' : '展开'}备注：${row.title}`} title={expanded ? '收起备注' : '展开完整备注'} onClick={() => setExpanded(value => !value)}><Icon name={expanded ? 'up' : 'down'} /></button>}
    </div> : null}
    {row.unavailableReason && <p className="dtw-card-unavailable"><Icon name="info" />{row.unavailableReason}</p>}
    <footer className="dtw-card-actions">
      <div className="dtw-card-info">
        {progress || <>
        {activity && <span className="dtw-origin" title={row.workspaceTitle}>{row.workspaceTitle}</span>}
        {activity && row.status === 'running' && row.session?.observedSince ? <ObservedTime since={row.session.observedSince} /> :
          <time className="dtw-card-updated" title={stamp ? `会话更新时间 ${new Date(updatedAt).toLocaleString('zh-CN', { hour12: false })}（不等同于上次 AI 回复时间）` : '更新时间未知'} dateTime={stamp ?? undefined}>{formatUpdatedAt(updatedAt)}</time>}
        {!activity && <span className="dtw-source"><span className="dtw-sr-only">关注来源：</span>{row.entry.source === 'sidechat' ? '侧聊自动纳入' : row.entry.source === 'auto' ? '自动纳入' : '手动关注'}</span>}
        </>}
      </div>
      <button type="button" className="dtw-button dtw-card-open" disabled={disabled || opening || !!row.unavailableReason} onClick={onOpen} aria-label={`${action}：${row.title}`} title={row.unavailableReason || (editing ? '先保存或取消备注' : '返回原生会话页面')}><Icon name="arrow" />{opening ? '正在打开…' : action}</button>
      <details className="dtw-card-menu" ref={menu} onToggle={event => {
        const element = event.currentTarget
        if (event.target !== element) return
        setMenuOpen(element.open)
        if (!element.open) {
          const extra = element.querySelector<HTMLDetailsElement>('.dtw-card-extra')
          if (extra) extra.open = false
        }
      }} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) closeMenu() }} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeMenu(true) } }}>
        <summary ref={menuTrigger} className="dtw-icon-button" aria-label={`更多操作：${row.title}`} aria-disabled={disabled} tabIndex={disabled ? -1 : 0} onClick={event => { if (disabled) event.preventDefault() }} onKeyDown={event => { if (disabled && (event.key === 'Enter' || event.key === ' ')) event.preventDefault() }} title="复制、移动分类、修改会话名、备注、排序与取消关注"><Icon name="more" /></summary>
        <div className="dtw-card-menu-panel">
          {suggest && <RenameAction title={row.title} disabled={disabled || opening || !!row.unavailableReason} run={() => menuAction(suggest)} />}
          <ReferenceButton id={row.entry.sessionId} title={row.title} disabled={disabled || !!row.unavailableReason} close={() => closeMenu(true)} />
          <div className="dtw-menu-move" role="group" aria-label="移动到">
            <span>移动到</span>
            {COLUMNS.filter(column => column.id !== row.entry.columnId).map(column => <button key={column.id} type="button" disabled={moveDisabled} aria-label={`移到${column.title}：${row.title}`} title={row.mirrored ? '请在「我的关注」原卡片移动' : undefined} onClick={() => menuAction(() => onMove(column.id))}>{column.title}</button>)}
          </div>
          {!row.mirrored && <div className="dtw-menu-move dtw-menu-order" role="group" aria-label="组内排序">
            <span>{row.entry.pinned ? '置顶区排序' : '组内排序'}</span>
            <button type="button" className="dtw-pin-action" disabled={disabled || !range} aria-label={`${cardActions[pinAction]}：${row.title}`} onClick={() => menuAction(() => onOrder(pinAction))}>{cardActions[pinAction]}</button>
            {(['top', 'up', 'down', 'bottom'] as const).map(action => <button key={action} type="button"
              disabled={disabled || !range || (action === 'up' || action === 'top' ? range.first === row : range.last === row)}
              aria-label={`${cardActions[action]}：${row.title}`} title={cardActions[action]}
              onClick={() => menuAction(() => onOrder(action))}>{action === 'top' ? '顶部' : action === 'bottom' ? '底部' : cardActions[action]}</button>)}
          </div>}
          <div className="dtw-menu-copy">
            <button type="button" disabled={disabled} onClick={() => menuAction(() => { void copySession(false) })} aria-label={`复制 Session ID：${row.title}`}><Icon name="copy" />复制 ID</button>
            <button type="button" disabled={disabled} onClick={() => menuAction(() => { void copySession(true) })} aria-label={`复制名称和 ID：${row.title}`}><Icon name="copy" />复制名称和 ID</button>
          </div>
          <SessionOperations autoSummary={autoSummary} title={row.title} run={menuAction} unavailable={disabled || opening || !!row.unavailableReason}
            sidechat={row.entry.source === 'sidechat' || !!row.session?.sidechat} batchDisabled={disabled || opening}
            editNote={row.mirrored ? undefined : editNote} hasNote={!!row.entry.note} onRename={onRename}
            onBatchTitle={onBatchTitle} onUndoTitle={onUndoTitle}
            onArchive={onArchive} onIdeaArchive={row.mirrored ? undefined : onIdeaArchive} />
          <button type="button" className="dtw-menu-danger" disabled={disabled} onClick={() => menuAction(onUnfollow)} aria-label={`取消关注：${row.title}`}><Icon name="close" />取消关注</button>
        </div>
      </details>
    </footer>
  </article>
}
