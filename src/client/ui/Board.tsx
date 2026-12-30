import { TypeFilter } from './TitleType.tsx'
import { archiveFeedback } from './archive-feedback.ts'
import { numberedTitle, splitTitle } from '../../shared/session-number.ts'
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type DragEvent } from 'react'
import { BoardActionsMenu } from './BoardActionsMenu.tsx'
import { policyLabels, useFocusGroups, useFocusPolicies } from './useFocusGroups.ts'
import { activityTime, orderByActivity, workspacePreview, type FocusPolicy } from './board-helpers.js'
import { OrganizeFocus } from './OrganizeFocus.tsx'
import { WorkspaceFocus } from './WorkspaceFocus.tsx'
import { DiagramSettings } from './Mermaid.tsx'
import { SummaryProgress, summaryProgress } from './SummaryProgress.tsx'
import { activitySections, useBoardLayout } from './adaptive.ts'
import { CompletedDrawer } from './CompletedDrawer.tsx'
import { RecentSessions, RecentSettings } from './RecentSessions.tsx'
import { Dialog } from './Dialog.tsx'
import { TitleDialog } from './TitleDialog.tsx'
import { TitleBatch, TitleSettings, type Trigger } from './TitleBatch.tsx'
import { cardActions, type CardAction, type TitleRecord } from '../../shared/model.ts'
import { IdeaArchiveDialog } from './IdeaArchiveDialog.tsx'
import type { IdeasController } from '../ideas-controller.ts'
import { initialSummaryState, summaryIsActive, summaryTaskLabel, type SummaryState, type SummaryTarget } from '../../shared/summary-tasks.ts'
import { DefaultModelSettings } from './DefaultModelSettings.tsx'
import { BOARD_COLUMNS, COLUMNS, STATUS_LABELS, type ArchiveBatchResult, type BoardControllerFace, type ColumnId, type Command, type SessionView, type WatchEntry } from '../../shared/model.js'
import { Icon } from './Icons.js'
import { activityPane, isRunningMirror, isWaitingPaneRow, moveAnchor, formatUpdatedAt, getAddDisabledReason, getBoardRows, groupWorkspaces, groupWorkspaceId, orderWorkspaceGroups, groupOrderStillCurrent, workspaceKey, locateDropTarget, matchesRow, matchesSession, uniqueSessions, workspaceOptions, type BoardRow } from './board-helpers.js'
import { SessionCard, StatusBadge, type NoteDraft } from './SessionCard.js'
import { RemovedList } from './RemovedList.js'
import { ChatBackgroundSettings } from './ChatBackgroundSettings.tsx'
import { ChatAvatarSettings } from './ChatAvatarSettings.tsx'
import { ChatMarkerSettings } from './ChatMarkerSettings.tsx'
import { initialGroupOrder, type GroupDragSnapshot, type GroupOrderClientState, type GroupOrderControllerFace } from '../../shared/group-order.ts'

interface UndoEntry { entry: WatchEntry }
interface DropPosition { columnId: ColumnId; beforeSessionId?: string; targetSessionId?: string; edge?: 'before' | 'after' }
type Modal = { type: 'completed' | 'placement-help' | 'organize' } | { type: 'idea-archive'; target: SummaryTarget } | { type: 'summaries' } | { type: 'settings' } | { type: 'archive'; targets: Array<{ id: string; title: string; reviewedAt?: number }>; result?: ArchiveBatchResult; fromRemoved?: boolean } | { type: 'bulk-unfollow'; ids: string[] } | { type: 'add'; columnId: ColumnId } | { type: 'removed' } | { type: 'rename' | 'ai-rename'; sessionId: string; title: string }
const MAX_SELECTION = 500
const PAGE_SIZE = 80
const countBadge = (count: number) => count > 0 ? <span className="dtw-action-count">{count}</span> : null
const EMPTY_GROUP_ORDER: GroupOrderClientState = { data: initialGroupOrder(), loaded: false, loading: false, saving: false }

export function AddDialog({ sessions, watchedIds, initialColumn, busy: externalBusy, openingId, onOpen, onArchive, onRestore, offline, runtimeReady, error, onClose, onRefresh, onAdd }: {
  onArchive?: (id: string) => Promise<ArchiveBatchResult>; onRestore?: (id: string) => Promise<boolean>
  openingId: string | null; onOpen: (id: string) => void
  sessions: SessionView[]; watchedIds: ReadonlySet<string>; initialColumn: ColumnId; busy: boolean; offline: boolean; runtimeReady: boolean; error?: string
  onClose: () => void; onRefresh: () => void; onAdd: (ids: string[], columnId: ColumnId) => Promise<boolean>
}) {
  const [query, setQuery] = useState('')
  const [workspace, setWorkspace] = useState('')
  const [targetColumn, setTargetColumn] = useState(initialColumn)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
  const [confirmId, setConfirmId] = useState<string>()
  const [operation, setOperation] = useState<string>()
  const [notice, setNotice] = useState<{ text: string; failed: boolean }>()
  const busy = externalBusy || !!operation
  const changeArchive = async (session: SessionView) => {
    if (busy || offline || !runtimeReady) return
    const { id, archived } = session
    if (archived ? !onRestore : !onArchive || confirmId !== id) return
    setOperation(id); setConfirmId(undefined); setNotice(undefined)
    try {
      const title = session.title.trim() || '未命名会话'
      if (archived) {
        if (!await onRestore!(id)) throw new Error('恢复失败，请刷新后重试。')
        setNotice({ text: `已恢复「${title}」，可按需重新关注。`, failed: false })
      } else {
        const result = await onArchive!(id)
        const item = result.items.find(row => row.sessionId === id)
        if (!item?.ok) throw new Error(item?.message || '归档结果未知，请刷新确认。')
        setSelected(previous => { const next = new Set(previous); next.delete(id); return next })
        setNotice({ text: result.syncWarning || `已归档「${title}」。`, failed: !!result.syncWarning })
      }
    } catch (cause) {
      setNotice({ text: cause instanceof Error ? cause.message : '操作失败，请刷新确认。', failed: true })
    } finally { setOperation(undefined) }
  }
  const searchId = useId()
  const workspaceId = useId()
  const targetId = useId()
  const options = useMemo(() => uniqueSessions(sessions), [sessions])
  const workspaces = useMemo(() => workspaceOptions(options), [options])
  const [archiveFilter, setArchiveFilter] = useState<'全部' | '未归档' | '已归档'>('全部')
  const [type, setType] = useState('')
  const filtered = useMemo(() => options.filter(session => matchesSession(session, query, workspace, archiveFilter) && (!type || (splitTitle(session.title).type ?? '未分类') === type)), [options, query, workspace, archiveFilter, type])
  const availableSelected = useMemo(() => options.filter(session => selected.has(session.id) && !getAddDisabledReason(session, watchedIds)).map(session => session.id), [options, selected, watchedIds])
  const staleSelection = selected.size - availableSelected.length
  const toggle = (sessionId: string) => setSelected(previous => { const next = new Set(previous); if (next.has(sessionId)) next.delete(sessionId); else if (next.size < MAX_SELECTION) next.add(sessionId); return next })

  return <Dialog title="会话管理" description="跨工作区搜索、进入、关注、归档和恢复会话。" busy={busy} onClose={onClose} className="dtw-dialog-add">
    <div className="dtw-dialog-tools"><div className="dtw-search"><Icon name="search" /><label className="dtw-sr-only" htmlFor={searchId}>搜索会话</label><input id={searchId} data-dtw-initial-focus type="search" value={query} onChange={event => { setConfirmId(undefined); setQuery(event.target.value); setVisibleCount(PAGE_SIZE) }} placeholder="搜索编号、标题、工作区或会话 ID…" /></div><label className="dtw-sr-only" htmlFor={workspaceId}>按工作区筛选会话</label><select id={workspaceId} value={workspace} onChange={event => { setConfirmId(undefined); setWorkspace(event.target.value); setVisibleCount(PAGE_SIZE) }}><option value="">全部工作区</option>{workspaces.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></div>
    <div className="dtw-archive-filter" role="group" aria-label="按归档状态筛选">
      <TypeFilter value={type} change={value => { setConfirmId(undefined); setVisibleCount(PAGE_SIZE); setType(value) }} />
      {(['全部', '未归档', '已归档'] as const).map(value => <button type="button" key={value} aria-pressed={archiveFilter === value}
        onClick={() => { setArchiveFilter(value); setVisibleCount(PAGE_SIZE); setConfirmId(undefined) }}>{value}</button>)}
    </div>
    {notice && !error && <div className={notice.failed ? 'dtw-dialog-error' : 'dtw-dialog-note'} role={notice.failed ? 'alert' : 'status'}>{notice.text}</div>}
    {error && <div className="dtw-dialog-error" role="alert"><Icon name="warning" /><span>{error}</span></div>}
    {offline && <div className="dtw-dialog-error" role="status"><Icon name="info" /><span>连接已断开。当前选择已保留，重新连接后可继续添加。</span><button type="button" className="dtw-text-button" disabled={busy} onClick={onRefresh}>重新连接</button></div>}
    <div className="dtw-session-options" aria-label="已有会话列表" aria-busy={!runtimeReady}>
      {!runtimeReady ? <div className="dtw-empty"><Icon name="refresh" /><strong>正在同步会话目录</strong><p>目录就绪后即可选择已有会话。</p></div> : filtered.length === 0 ? <div className="dtw-empty"><Icon name="search" /><strong>{options.length ? '没有找到匹配的会话' : '暂无可用会话'}</strong><p>{options.length ? '试试调整搜索词、工作区或归档状态。' : '可以刷新目录后重试。'}</p><button type="button" className="dtw-button dtw-button-small" disabled={busy} onClick={onRefresh}>刷新目录</button></div> : filtered.slice(0, visibleCount).map(session => {
        const reason = getAddDisabledReason(session, watchedIds)
        const selectedHere = selected.has(session.id)
        const atLimit = !selectedHere && selected.size >= MAX_SELECTION
        const canOpen = session.openable && !session.archived && !session.missing && !session.subagent
        return <div className="dtw-session-option" key={session.id}>
          <label className={`dtw-option-select ${reason || atLimit ? 'dtw-session-option-disabled' : ''}`}>
          <input type="checkbox" disabled={busy || !!reason || atLimit} checked={watchedIds.has(session.id) || selectedHere} onChange={() => toggle(session.id)} aria-label={`关注：${session.title || '未命名会话'}`} />
          <span className="dtw-option-main"><span className="dtw-option-title">{session.title.trim() || '未命名会话'}</span><span className="dtw-option-meta"><Icon name="folder" />{session.workspaceTitle.trim() || '未命名工作区'}<span>·</span>{formatUpdatedAt(session.updatedAt)}</span>{(reason || atLimit) && <span className="dtw-option-reason">{reason || '一次最多选择 500 条会话'}</span>}</span>
          </label>
          <div className="dtw-option-actions">
            {session.archived ? <span className="dtw-option-meta">已归档</span> : <StatusBadge status={session.status} waitingLabel={session.waitingLabel} />}
            <div className="dtw-option-links">
              {canOpen && <button type="button" className="dtw-text-button" disabled={busy || offline} aria-label={`进入对话：${session.title.trim() || '未命名会话'}`} onClick={() => onOpen(session.id)}>{openingId === session.id ? '打开中…' : '进入对话'}</button>}
              {canOpen && onArchive && <button type="button" className="dtw-text-button" disabled={busy || offline} aria-expanded={confirmId === session.id} aria-label={`归档：${session.title}`} onClick={() => { setNotice(undefined); setConfirmId(confirmId === session.id ? undefined : session.id) }}>归档</button>}
              {session.archived && !session.subagent && !session.missing && onRestore && <button type="button" className="dtw-text-button" disabled={busy || offline} aria-label={`恢复会话：${session.title}`} onClick={() => { void changeArchive(session) }}>恢复会话</button>}
            </div>
          </div>
          {canOpen && confirmId === session.id && <div className="dtw-option-confirm">
            <span>归档后会自动取消关注，保留对话记录。不会强制停止运行。</span>
            <button type="button" className="dtw-button dtw-button-small" disabled={busy} onClick={() => setConfirmId(undefined)}>取消</button>
            <button type="button" className="dtw-button dtw-button-small dtw-button-primary" disabled={busy || offline} onClick={() => { void changeArchive(session) }}>确认归档</button>
          </div>}
        </div>
      })}
      {runtimeReady && filtered.length > visibleCount && <button type="button" className="dtw-load-more" onClick={() => setVisibleCount(count => count + PAGE_SIZE)}>再显示 {Math.min(PAGE_SIZE, filtered.length - visibleCount)} 条（共 {filtered.length} 条）</button>}
    </div>
    <div className="dtw-dialog-note"><Icon name="info" /><span>点击「进入对话」直接打开原会话，不会提交勾选的关注项。</span></div>
    {staleSelection > 0 && <p className="dtw-selection-warning" role="status">有 {staleSelection} 条已选会话的状态发生变化，提交时会跳过；其余选择仍保留。<button type="button" className="dtw-text-button" disabled={busy} onClick={() => setSelected(new Set(availableSelected))}>清除不可添加的选择</button></p>}
    <footer className="dtw-dialog-footer"><span className="dtw-selection-summary" role="status">已选择 <strong>{availableSelected.length}</strong> 条</span><label htmlFor={targetId}>加入</label><select id={targetId} value={targetColumn} disabled={busy} onChange={event => setTargetColumn(event.target.value as ColumnId)}>{COLUMNS.map(column => <option key={column.id} value={column.id}>{column.title}</option>)}</select><button type="button" className="dtw-button" disabled={busy} onClick={onClose}>取消</button><button type="button" className="dtw-button dtw-button-primary" disabled={busy || offline || !runtimeReady || !availableSelected.length} onClick={() => { void onAdd(availableSelected, targetColumn) }}>{busy && !openingId && !operation ? '正在保存…' : '关注选中会话'}</button></footer>
  </Dialog>
}

export function MyFocusBoard({ controller, groupOrder, onNewSession, locateRequest, onLocated, ideas, onViewIdea }: {
  ideas?: IdeasController
  onViewIdea?: (id: string) => void
  controller: BoardControllerFace
  groupOrder?: GroupOrderControllerFace
  onNewSession?: (workspaceId?: string) => void | Promise<void>
  locateRequest?: { sessionId: string }
  onLocated?: (request: { sessionId: string }) => void
}) {
  const subscribe = useCallback((listener: () => void) => controller.subscribe(listener), [controller])
  const getSnapshot = useCallback(() => controller.getSnapshot(), [controller])
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const subscribeGroupOrder = useCallback((listener: () => void) => groupOrder?.subscribe(listener) ?? (() => {}), [groupOrder])
  const getGroupOrder = useCallback(() => groupOrder?.getSnapshot() ?? EMPTY_GROUP_ORDER, [groupOrder])
  const groupState = useSyncExternalStore(subscribeGroupOrder, getGroupOrder, getGroupOrder)
  // 状态变化可能让卡片跨列重挂载，草稿在看板层保存以免丢失输入。
  const [noteDrafts, setNoteDrafts] = useState<Record<string, NoteDraft>>({})
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [query, setQuery] = useState('')
  const [workspace, setWorkspace] = useState('')
  const [status, setStatus] = useState('')
  const [category, setCategory] = useState('')
  const [modal, setModal] = useState<Modal | { type: 'titles'; ids: string[]; trigger?: Trigger; hidden: string[]; recentId?: string } | { type: 'undo-title'; record: TitleRecord } | null>(null)
  const history = useMemo(() => new Map(state.board.titleHistory?.map(item => [item.sessionId, item])), [state.board.titleHistory])
  const undoTitle = (id: string) => {
    const record = history.get(id)
    if (record) {
      const number = state.sessions.find(s => s.id === id)?.number
      controller.clearError(); setLocalError(undefined)
      setModal({ type: 'undo-title', record: { ...record, applied: numberedTitle(record.applied, number), previous: numberedTitle(record.previous, number) } })
    }
  }
  const [summaries, setSummaries] = useState(initialSummaryState)
  const [summaryError, setSummaryError] = useState<string>()
  const [discardingSummary, setDiscardingSummary] = useState<string>()
  const [summaryStartsState, setSummaryStartsState] = useState(new Map<string, string>())
  const [backgroundIds, setBackgroundIds] = useState(new Set<string>())
  const summaryStarts = useRef(new Set<string>())
  const acceptSummaries = useCallback((next: SummaryState) => {
    setSummaries(previous => next.revision >= previous.revision ? next : previous)
  }, [])
  const refreshSummaries = useCallback(async () => {
    if (!ideas) return
    try { acceptSummaries(await ideas.readSummaries()); setSummaryError(undefined) }
    catch { setSummaryError('暂时无法读取摘要任务，请刷新重试。') }
  }, [ideas, acceptSummaries])
  const runningSummary = summaries.tasks.some(summaryIsActive)
  const pendingSummaryCount = summaries.tasks.filter(task => task.status !== 'completed').length
  useEffect(() => { if (ideas && state.connected) void refreshSummaries() }, [ideas, state.connected, refreshSummaries])
  useEffect(() => {
    if (!ideas || !state.connected || !runningSummary) return
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') void refreshSummaries() }, 1500)
    return () => clearInterval(timer)
  }, [ideas, state.connected, runningSummary, refreshSummaries])
  const startSummary = async (target: SummaryTarget, retry = false) => {
    if (!ideas || summaryStarts.current.has(target.sessionId)) return
    summaryStarts.current.add(target.sessionId)
    setSummaryStartsState(previous => new Map(previous).set(target.sessionId, ''))
    let failure: string | undefined
    try {
      const current = await ideas.readSummaries()
      setSummaryError(undefined)
      acceptSummaries(current)
      const existing = current.tasks.find(task => task.sessionId === target.sessionId)
      if (!existing || (retry && existing.status === 'failed')) acceptSummaries(await ideas.startSummary(target, state.board.settings.autoCompleteSummary))
    } catch (reason) {
      failure = (reason instanceof Error && reason.message) || '摘要任务提交失败，请重试。'
      void refreshSummaries()
    } finally {
      summaryStarts.current.delete(target.sessionId)
      setSummaryStartsState(previous => {
        const next = new Map(previous)
        if (failure) next.set(target.sessionId, failure)
        else next.delete(target.sessionId)
        return next
      })
    }
  }
  const openSummary = (target: SummaryTarget) => {
    if (state.board.settings.autoCompleteSummary) {
      setBackgroundIds(previous => new Set(previous).add(target.sessionId))
    } else setModal({ type: 'idea-archive', target })
    void startSummary(target)
  }
  const tasksById = useMemo(() => new Map(summaries.tasks.map(task => [task.sessionId, task])), [summaries])
  const cardProgress = (sessionId: string, title: string) => {
    if (!ideas || !onViewIdea) return null
    const task = tasksById.get(sessionId)
    if (!backgroundIds.has(sessionId) && !(state.board.settings.autoCompleteSummary && task && task.status !== 'completed')) return null
    const pending = summaryStartsState.get(sessionId)
    const value = summaryProgress(task, pending === '', pending)
    if (!value) return null
    return <SummaryProgress value={value} view={() => setModal({ type: 'idea-archive', target: { sessionId, title: title.slice(0, 300) } })} />
  }
  const [pending, setPending] = useState(false)
  const pendingRef = useRef(false)
  const [openingId, setOpeningId] = useState<string | null>(null)
  const [localError, setLocalError] = useState<string | undefined>()
  const [notice, setNotice] = useState('')
  const [undo, setUndo] = useState<UndoEntry | null>(null)
  const [toastHovered, setToastHovered] = useState(false)
  const [toastFocused, setToastFocused] = useState(false)
  const toast = useRef<HTMLElement>(null)
  const dismissToast = useCallback(() => {
    setNotice('')
    setUndo(null)
    setToastHovered(false)
    setToastFocused(false)
  }, [])
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const draggingRef = useRef<string | null>(null)
  const groupDragRef = useRef<GroupDragSnapshot | null>(null)
  const [draggingGroup, setDraggingGroup] = useState<string | null>(null)
  const [groupDrop, setGroupDrop] = useState<{ columnId: ColumnId; workspaceId: string; edge: 'before' | 'after' } | null>(null)
  const [drop, setDrop] = useState<DropPosition | null>(null)
  const [collapsedColumns, setCollapsedColumns] = useState<Set<ColumnId>>(() => new Set())
  const { policies, change: changePolicy, warning: policyWarning } = useFocusPolicies()
  const [collapsedGroups, setCollapsedGroups] = useFocusGroups('collapsed', policies)
  const [workspaceDialog, setWorkspaceDialog] = useState<{ key: string; title: string }>()
  const openWorkspace = (group: { key: string; title: string }) => {
    controller.clearError(); setLocalError(undefined)
    setWorkspaceDialog({ key: group.key, title: group.title })
  }
  const [activityNow, setActivityNow] = useState(Date.now)
  useEffect(() => {
    const update = () => setActivityNow(Date.now())
    const timer = setInterval(update, 60_000)
    window.addEventListener('focus', update)
    return () => { clearInterval(timer); window.removeEventListener('focus', update) }
  }, [])
  const [revealed, setRevealed] = useState<Set<string>>(() => new Set())
  const root = useRef<HTMLDivElement>(null)
  const searchId = useId()
  const autoId = useId()
  const mirrorId = useId()
  const rows = useMemo(() => getBoardRows(state), [state])
  const homeRows = useMemo(() => rows.filter(row => !row.mirrored && row.entry.columnId !== 'completed'), [rows])
  const completedRows = useMemo(() => rows.filter(row => row.entry.columnId === 'completed'), [rows])
  const workspaces = useMemo(() => workspaceOptions(state.sessions), [state.sessions])
  const watchedIds = useMemo(() => new Set(state.board.entries.map(entry => entry.sessionId)), [state.board.entries])
  const grouped = useMemo(() => Object.fromEntries(COLUMNS.map(column => [column.id, rows.filter(row => row.displayColumnId === column.id)])) as Record<ColumnId, BoardRow[]>, [rows])
  const visible = useMemo(() => homeRows.filter(row => matchesRow(row, query, workspace, status) && (!category || (splitTitle(row.title).type ?? '未分类') === category)), [homeRows, query, workspace, status, category])
  const visibleIds = useMemo(() => new Set(visible.map(row => row.entry.sessionId)), [visible])
  const busy = state.loading || state.saving || pending || groupState.saving
  const disabled = busy || !state.connected
  useEffect(() => {
    const focusInside = toastFocused && toast.current?.matches(':focus-within')
    if ((!notice && !undo) || toastHovered || focusInside || busy || modal) return
    const timer = setTimeout(dismissToast, undo ? 5000 : 3000)
    return () => clearTimeout(timer)
  }, [notice, undo, toastHovered, toastFocused, busy, modal, dismissToast])
  const error = localError || state.error || groupState.error
  const filtered = !!query.trim() || !!workspace || !!status || !!category
  const selectedIds = [...selected].filter(id => watchedIds.has(id))
  const selectableIds = visible.map(row => row.entry.sessionId)
  const [locating, setLocating] = useState<typeof locateRequest>()
  useEffect(() => {
    if (!locateRequest || busy || modal || workspaceDialog || !state.connected || !state.runtimeReady) return
    const row = rows.find(item => !item.mirrored && item.entry.sessionId === locateRequest.sessionId)
    if (!row) {
      setUndo(null)
      setNotice(state.error ? '暂时无法定位当前会话，请刷新工作台后重试。' : '当前会话未在关注看板中。')
      onLocated?.(locateRequest)
      return
    }
    if (row.entry.columnId === 'completed') {
      setModal({ type: 'completed' })
      setLocating(locateRequest)
      return
    }
    if (!matchesRow(row, query)) setQuery('')
    if (workspace && workspace !== row.session?.workspaceId) setWorkspace('')
    if (status && status !== row.status) setStatus('')
    if (category && (splitTitle(row.title).type ?? '未分类') !== category) setCategory('')
    setCollapsedColumns(previous => previous.has(row.displayColumnId) ? new Set([...previous].filter(id => id !== row.displayColumnId)) : previous)
    const key = JSON.stringify([row.displayColumnId, activityPane(row), workspaceKey(row)])
    setRevealed(previous => previous.has(row.entry.sessionId) ? previous : new Set(previous).add(row.entry.sessionId))
    setCollapsedGroups(previous => previous.has(key) ? new Set([...previous].filter(id => id !== key)) : previous)
    setLocating(locateRequest)
  }, [locateRequest, busy, modal, workspaceDialog, state.connected, state.runtimeReady, state.error, rows, query, workspace, status, category, onLocated])
  useEffect(() => {
    if (!locating || locating !== locateRequest) return
    const frame = requestAnimationFrame(() => {
      const card = [...(root.current?.querySelectorAll<HTMLElement>('[data-dtw-session]:not([data-dtw-mirrored])') ?? [])]
        .find(item => item.dataset.dtwSession === locating.sessionId)
      if (card) {
        card.focus({ preventScroll: true })
        card.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }
      setLocating(undefined)
      onLocated?.(locating)
    })
    return () => cancelAnimationFrame(frame)
  }, [locating, locateRequest, onLocated])
  useEffect(() => { setSelected(new Set()) }, [query, workspace, status, category])
  const toggleSelected = (id: string) => setSelected(previous => {
    const next = new Set([...previous].filter(value => watchedIds.has(value)))
    if (next.has(id)) next.delete(id)
    else if (next.size < MAX_SELECTION) next.add(id)
    return next
  })

  const perform = async (operation: () => Promise<boolean>): Promise<boolean> => {
    if (pendingRef.current || controller.getSnapshot().loading || controller.getSnapshot().saving || !controller.getSnapshot().connected) return false
    pendingRef.current = true
    setPending(true)
    setLocalError(undefined)
    try {
      const success = await operation()
      if (!success && !controller.getSnapshot().error) setLocalError('操作未保存，请重试。当前输入已保留。')
      return success
    } catch {
      setLocalError('操作失败，请稍后重试。当前输入已保留。')
      return false
    } finally { pendingRef.current = false; setPending(false) }
  }
  const command = (value: Command) => perform(() => controller.command(value))
  const closeModal = () => {
    if (busy) return
    if (modal?.type === 'archive' && modal.fromRemoved) {
      setLocalError(undefined)
      setModal({ type: 'removed' })
    } else setModal(null)
  }
  const showArchive = (targets: Array<{ id: string; title: string }>, fromRemoved = false) => {
    controller.clearError(); setLocalError(undefined)
    setModal({ type: 'archive', targets, fromRemoved })
  }
  const requestArchive = (ids: string[]) => showArchive(ids.map(id => ({ id, title: rows.find(row => row.entry.sessionId === id)?.title ?? id })))
  const submitArchive = async () => {
    if (modal?.type !== 'archive' || !controller.archiveSessions) return
    const current = modal
    const ids = current.result ? current.result.items.filter(item => !item.ok).map(item => item.sessionId) : current.targets.map(target => target.id)
    if (!ids.length) return
    const latestRows = new Map(getBoardRows(controller.getSnapshot()).filter(row => !row.mirrored).map(row => [row.entry.sessionId, row]))
    if (current.targets.some(target => {
      if (target.reviewedAt === undefined || !ids.includes(target.id)) return false
      const row = latestRows.get(target.id)
      return !row || row.entry.pinned || row.status !== 'idle' || !!row.unavailableReason || row.title !== target.title || activityTime(row) !== target.reviewedAt
    })) { setLocalError('待归档会话已有变化，请重新整理并确认。'); return }
    await perform(async () => {
      const result = await controller.archiveSessions!(ids)
      const feedback = archiveFeedback(current.targets, result, current.result)
      if (feedback.notice) {
        setModal(current.fromRemoved ? {type:'removed'} : null)
        setNotice(feedback.notice)
      } else setModal({ ...current, result: feedback.result })
      const succeeded = new Set(feedback.result.items.filter(item => item.ok).map(item => item.sessionId))
      setSelected(previous => new Set([...previous].filter(id => !succeeded.has(id))))
      setUndo(null)
      return true
    })
  }
  const refresh = async () => {
    if (pendingRef.current || busy) return
    pendingRef.current = true
    setPending(true)
    setLocalError(undefined)
    try { await Promise.all([controller.refresh(), groupOrder?.refresh()]) } catch { setLocalError('刷新失败，请稍后重试。现有关注记录仍保留。') }
    finally { pendingRef.current = false; setPending(false) }
  }
  const openSession = async (sessionId: string) => {
    if (openingId || disabled) return
    setOpeningId(sessionId)
    setLocalError(undefined)
    try {
      if (await controller.openSession(sessionId)) {
        if (modal?.type === 'add') setModal(null)
        if (workspaceDialog) setWorkspaceDialog(undefined)
      } else if (!controller.getSnapshot().error) setLocalError('暂时无法打开原对话，请刷新后重试。')
    }
    catch { setLocalError('打开原对话失败，请稍后重试。') }
    finally { setOpeningId(null) }
  }
  const revealColumn = (columnId: ColumnId) => setCollapsedColumns(previous => {
    if (!previous.has(columnId)) return previous
    const next = new Set(previous)
    next.delete(columnId)
    return next
  })
  const revealGroup = (_columnId: ColumnId, sessionId: string) => {
    if (_columnId === 'focus') setRevealed(previous => new Set(previous).add(sessionId))
    const matches = getBoardRows(controller.getSnapshot()).filter(item => item.entry.sessionId === sessionId)
    for (const row of matches) revealColumn(row.displayColumnId)
    setCollapsedGroups(previous => {
      const next = new Set(previous)
      for (const row of matches) next.delete(JSON.stringify([row.displayColumnId, activityPane(row), workspaceKey(row)]))
      return next
    })
  }
  const toggleColumn = (columnId: ColumnId) => setCollapsedColumns(previous => {
    const next = new Set(previous)
    if (needsFocus) next.delete('focus')
    if (next.has(columnId)) next.delete(columnId)
    else if (next.size < BOARD_COLUMNS.length - 1) next.add(columnId)
    return next
  })
  const addSessions = async (ids: string[], columnId: ColumnId) => {
    const before = new Set(controller.getSnapshot().board.entries.map(e => e.sessionId))
    const success = await command({ type: 'add', sessionIds: ids, columnId })
    if (success) { revealColumn(columnId); ids.forEach(id => revealGroup(columnId, id)); setModal(null); setNotice(`已关注 ${ids.length} 条会话。`); setUndo(null) }
    if (success && columnId === 'focus' && controller.getSnapshot().board.titleOptions?.focus) {
      const added = ids.filter(id => !before.has(id))
      if (added.length) setModal({ type: 'titles', ids: added, trigger: 'focus', hidden: [] })
    }
    return success
  }
  const orderCards = async (action: CardAction, sessionIds: string[]) => {
    if (!state.runtimeReady || !sessionIds.length) return
    const ids = new Set(sessionIds)
    const groupKey = (row: BoardRow) => JSON.stringify([row.entry.columnId, workspaceKey(row), !!row.entry.pinned])
    const groups = new Set(homeRows.filter(row => ids.has(row.entry.sessionId)).map(groupKey))
    const members = homeRows.filter(row => groups.has(groupKey(row))).map(row => ({ sessionId: row.entry.sessionId, workspaceId: row.session?.workspaceId ?? '' }))
    if (await command({ type: 'orderCards', action, expectedRevision: state.board.revision, sessionIds, members })) {
      setNotice(`${ids.size} 条卡片已按组${cardActions[action]}。`)
      if (selecting) { setSelected(new Set()); setSelecting(false) }
    }
  }
  const move = async (sessionId: string, columnId: ColumnId, beforeSessionId?: string) => {
    const before = controller.getSnapshot().board.entries.find(e => e.sessionId === sessionId)?.columnId
    if (await command({ type: 'move', sessionId, columnId, ...(beforeSessionId ? { beforeSessionId } : {}) })) {
      revealColumn(columnId)
      revealGroup(columnId, sessionId)
      setNotice(`已移至「${COLUMNS.find(column => column.id === columnId)?.title}」。`)
      if (before && before !== columnId && columnId === 'completed' && controller.getSnapshot().board.titleOptions?.completed) {
        setModal({ type: 'titles', ids: [sessionId], trigger: 'completed', hidden: [] })
      }
    }
  }
  const unfollow = async (sessionId: string) => {
    const entries = controller.getSnapshot().board.entries
    const current = entries.find(entry => entry.sessionId === sessionId)
    if (!current) { setModal(null); setNotice('这条会话已取消关注。'); return }
    if (await command({ type: 'unfollow', sessionId })) {
      setUndo({ entry: { ...current } })
      setNotice('已移入「已取消关注」，可随时恢复。自动纳入会跳过这条会话，原对话仍保留。')
      setModal(null)
    }
  }
  const clearDrag = () => { draggingRef.current = null; groupDragRef.current = null; setDraggingId(null); setDraggingGroup(null); setDrop(null); setGroupDrop(null) }
  const reorderGroup = async (snapshot: GroupDragSnapshot, beforeId?: string) => {
    if (!groupOrder || disabled || selecting || !groupOrder.getSnapshot().loaded || snapshot.sourceId === beforeId) return
    if (!groupOrderStillCurrent(controller.getSnapshot(), groupOrder.getSnapshot().data, snapshot)) { setLocalError('分组或顺序已变化，请刷新后重新排序。'); return }
    setLocalError(undefined); controller.clearError(); groupOrder.clearError()
    const ok = await groupOrder.reorder({ ...snapshot, ...(beforeId ? { beforeId } : {}) })
    if (ok) setNotice(filtered ? '分组顺序已保存；排序包含当前筛选隐藏的分组。' : '分组顺序已保存，所属分类与会话不变。')
  }
  const groupDropAnchor = (event: DragEvent<HTMLElement>, snapshot: GroupDragSnapshot): string | undefined => {
    for (const node of event.currentTarget.querySelectorAll<HTMLElement>('.dtw-workspace-group')) {
      if (!node.getClientRects().length) continue
      let id: unknown
      try { id = JSON.parse(node.dataset.dtwWorkspace ?? 'null') } catch { continue }
      if (typeof id !== 'string' || id === snapshot.sourceId || !snapshot.workspaceIds.includes(id) || node.closest('[data-mirror-only]')) continue
      const rect = node.getBoundingClientRect()
      if (event.clientY < (rect.top + rect.bottom) / 2) return id
    }
    return undefined
  }
  const dropPosition = (event: DragEvent<HTMLElement>, columnId: ColumnId): DropPosition => {
    const pane = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-dtw-pane]')?.dataset.dtwPane : undefined
    if (pane === 'running' && event.target instanceof Element && event.target.closest('[data-mirror-only]')) return { columnId, beforeSessionId: draggingRef.current ?? undefined }
    const element = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-dtw-session]') : null
    if (element?.dataset.dtwSession === draggingRef.current) return { columnId, beforeSessionId: draggingRef.current ?? undefined }
    const source = rows.find(row => !row.mirrored && row.entry.sessionId === draggingRef.current)
    const paneRows = columnId === 'waiting' ? grouped.waiting.filter(isWaitingPaneRow) : grouped[columnId].filter(row => !row.mirrored)
    const ownRows = paneRows.filter(row => source && !row.mirrored && row.entry.pinned === source.entry.pinned && workspaceKey(row) === workspaceKey(source))
    const ownIds = new Set(ownRows.map(row => row.entry.sessionId))
    const groupElement = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-dtw-workspace]')].find(node => node.dataset.dtwWorkspace === (source && workspaceKey(source)))
    const hoveredGroup = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-dtw-workspace]') : null
    // 拖入其他工作区的区域只改变分类，不能改变会话所属工作区。
    if (hoveredGroup && hoveredGroup !== groupElement) return source?.entry.columnId === columnId ? { columnId, beforeSessionId: source.entry.sessionId } : { columnId }
    const nodes = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-dtw-session]')].filter(node => ownIds.has(node.dataset.dtwSession ?? ''))
    const boxes = nodes.filter(node => node.dataset.dtwSession !== draggingRef.current && node.getClientRects().length > 0).map(node => {
      const rect = node.getBoundingClientRect()
      return { sessionId: node.dataset.dtwSession!, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
    })
    const grid = groupElement?.querySelector('.dtw-cards')
    const tracks = grid ? getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length : 1
    const target = locateDropTarget(boxes, event.clientX, event.clientY, tracks > 1 ? 'grid' : 'list')
    if (!target) return { columnId }
    return { columnId, targetSessionId: target.sessionId, edge: target.edge, beforeSessionId: moveAnchor(ownRows, target.sessionId, target.edge, columnId, draggingRef.current ?? '') }
  }
  const updateDrop = (position: DropPosition) => setDrop(previous => previous?.columnId === position.columnId && previous.beforeSessionId === position.beforeSessionId && previous.targetSessionId === position.targetSessionId && previous.edge === position.edge ? previous : position)
  const restoreRemoved = async (sessionId: string): Promise<boolean> => {
    if (!await command({ type: 'restore', sessionId })) return false
    const entry = controller.getSnapshot().board.entries.find(item => item.sessionId === sessionId)
    if (entry) { revealColumn(entry.columnId); revealGroup(entry.columnId, sessionId) }
    if (undo?.entry.sessionId === sessionId) setUndo(null)
    setNotice('已恢复关注、已保存的备注与可恢复的列内位置。')
    return true
  }
  const restore = async () => { if (undo) await restoreRemoved(undo.entry.sessionId) }

  const selectionDisabled = disabled || !!openingId || Object.keys(noteDrafts).length > 0
  const [menuActive, setMenuActive] = useState(false)
  useEffect(() => {
    const node = root.current
    if (!node) return
    const sync = () => setMenuActive(!!node.querySelector('.dtw-card-menu[open], .dtw-board-more[open], .dtw-recent-menu:popover-open'))
    node.addEventListener('toggle', sync, true)
    return () => node.removeEventListener('toggle', sync, true)
  }, [])
  useEffect(() => {
    if (menuActive && !root.current?.querySelector('.dtw-card-menu[open], .dtw-board-more[open], .dtw-recent-menu:popover-open')) setMenuActive(false)
  }, [menuActive, rows])
  const { layout, mode, choose } = useBoardLayout(grouped.waiting, state.connected && state.runtimeReady && !state.loading,
    !!(modal || workspaceDialog || draggingId || draggingGroup || selecting || menuActive || selectionDisabled))
  const compact = layout === 'compact'
  const dragTarget = !!draggingId && !grouped.waiting.length
  const showActivity = !compact || grouped.waiting.length > 0 || dragTarget
  const activeColumns = BOARD_COLUMNS.filter(column => column.id !== 'waiting' || showActivity)
  // 布局切换后若剩下的两列均已折叠，临时露出关注区，不改用户保存的折叠选择。
  const needsFocus = compact && collapsedColumns.has('focus') && collapsedColumns.has('later')
  const foldedColumn = (id: ColumnId) => collapsedColumns.has(id) && !(id === 'focus' && needsFocus)
  const tracks = activeColumns.filter(col => !compact || col.id !== 'waiting').map(col => foldedColumn(col.id) ? '44px'
    : compact && col.id === 'focus' ? 'minmax(0, 2fr)' : col.id === 'waiting' ? 'minmax(0, 1.1fr)' : 'minmax(0, 1fr)').join(' ')
  const selectionLabel = selecting ? '退出多选' : '多选'
  const toggleSelection = () => { clearDrag(); setSelected(new Set()); setSelecting(value => !value) }
  const openSummaries = () => { setModal({ type: 'summaries' }); void refreshSummaries() }
  const openBoardDialog = (type: 'completed' | 'removed' | 'placement-help' | 'settings') => {
    controller.clearError()
    setLocalError(undefined)
    setModal({ type })
  }

  const summaryDialog = ideas && onViewIdea ? (target: SummaryTarget, back: () => void) => <IdeaArchiveDialog key={target.sessionId}
    target={target} task={summaries.tasks.find(task => task.sessionId === target.sessionId)}
    taskError={summaryStartsState.get(target.sessionId) || summaryError}
    ideas={ideas} board={controller} starting={summaryStartsState.get(target.sessionId) === ''}
    onStart={() => { void startSummary({ sessionId: target.sessionId, title: target.title }, true) }}
    onFinish={async id => acceptSummaries(await ideas.finishSummary(id))}
    onClose={back} onViewIdea={id => { setModal(null); setWorkspaceDialog(undefined); onViewIdea(id) }} /> : undefined
  return <div className="dtw-root dtw-compact" ref={root} tabIndex={-1} aria-label="我的任务工作台">
    <main className="dtw-main" aria-busy={busy}>
      <header className="dtw-header">
        <div className="dtw-topbar">
          <div className="dtw-heading-group">
            <h1>我的关注</h1>
            <div className="dtw-stats" aria-label="已关注会话统计">
              <button type="button" className="dtw-stat-filter" aria-label="显示全部状态的已关注会话" aria-pressed={!status} title="清除状态筛选，保留搜索和工作区筛选" onClick={() => setStatus('')}><strong>{homeRows.length}</strong>已关注</button>
              {(['waiting', 'running', 'unread', 'idle'] as const).map(item => {
                const count = homeRows.filter(row => row.status === item).length
                return <button type="button" className="dtw-stat-filter" key={item}
                  data-needs-reply={item === 'waiting' && count > 0 ? true : undefined}
                  aria-label={`筛选${STATUS_LABELS[item]}会话`} aria-pressed={status === item}
                  aria-description={`共 ${count} 条${STATUS_LABELS[item]}会话`}
                  title={status === item ? '再次点击取消状态筛选' : `仅显示${STATUS_LABELS[item]}，保留搜索和工作区筛选`}
                  onClick={() => setStatus(previous => previous === item ? '' : item)}>
                  <i className={`dtw-dot dtw-dot-${item}`} aria-hidden="true" /><strong>{count}</strong>{STATUS_LABELS[item]}
                </button>
              })}
            </div>
          </div>
          <div className="dtw-header-actions">
            <div className="dtw-header-action-group">
              <button type="button" className="dtw-button dtw-wide-action" disabled={selectionDisabled} aria-pressed={selecting} onClick={toggleSelection}>{selectionLabel}</button>
              <BoardActionsMenu>{close => <>
                {!showActivity && <button type="button" disabled={disabled || !state.runtimeReady} onClick={() => { close(); setModal({ type: 'add', columnId: 'waiting' }) }}><Icon name="plus" />添加到「等我处理」</button>}
                {!selecting && <button type="button" className="dtw-narrow-action" disabled={selectionDisabled} onClick={() => { close(); toggleSelection() }}><Icon name="board" />多选</button>}
                <button type="button" onClick={() => { close(); openBoardDialog('completed') }}><Icon name="folder" />阶段完成{countBadge(completedRows.length)}</button>
                <button type="button" disabled={state.loading} onClick={() => { close(); openBoardDialog('removed') }}><Icon name="undo" />已取消关注</button>
                {ideas && !pendingSummaryCount && <button type="button" onClick={() => { close(); openSummaries() }}><Icon name="copy" />摘要任务</button>}
                <button type="button" onClick={() => { close(); openBoardDialog('placement-help') }}><Icon name="info" />归位说明</button>
                <button type="button" disabled={state.loading} aria-label="打开工作台设置" onClick={() => { close(); openBoardDialog('settings') }}><Icon name="settings" />设置</button>
              </>}</BoardActionsMenu>
            </div>
            <div className="dtw-header-action-group">
              <button type="button" className="dtw-button" disabled={disabled || !state.runtimeReady || !onNewSession} title={workspace ? `在「${workspaces.find(item => item.id === workspace)?.title ?? '所选工作区'}」新建会话` : '沿用当前工作区新建会话；无有效工作区时进入选择页'} onClick={() => { void perform(async () => { await onNewSession?.(workspace || undefined); return true }) }}><Icon name="plus" />新建会话</button>
              <button type="button" className="dtw-button dtw-button-primary" disabled={disabled || !state.runtimeReady} onClick={() => setModal({ type: 'add', columnId: 'focus' })}><Icon name="folder" />会话管理</button>
            </div>
          </div>
        </div>
        <div className="dtw-toolbar">
          <div className="dtw-search"><Icon name="search" /><label className="dtw-sr-only" htmlFor={searchId}>搜索已关注会话、工作区、备注或运行状态</label><input id={searchId} type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索编号、标题、备注或工作区…" /></div>
          <select value={workspace} onChange={event => setWorkspace(event.target.value)} aria-label="按工作区筛选已关注会话"><option value="">全部工作区</option>{workspaces.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select>
          <TypeFilter value={category} change={setCategory} />
          <select value={status} onChange={event => setStatus(event.target.value)} aria-label="按运行状态筛选已关注会话"><option value="">全部运行状态</option>{Object.entries(STATUS_LABELS).map(([value, title]) => <option key={value} value={value}>{title}</option>)}</select>
          <select className="dtw-layout-mode" aria-label="工作台布局" value={mode} onChange={event => choose(event.target.value as typeof mode)} title="自动根据待处理和运行数量切换，也可固定布局">
            <option value="auto">自动布局</option><option value="compact">固定双栏</option><option value="columns">固定三栏</option>
          </select>
          {ideas && pendingSummaryCount > 0 && <button type="button" className="dtw-button dtw-summary-action" onClick={openSummaries}>摘要任务{countBadge(pendingSummaryCount)}</button>}
          <button type="button" className="dtw-icon-button dtw-refresh" disabled={busy} onClick={() => { void refresh() }} title="刷新关注与会话目录" aria-label="刷新看板"><Icon name="refresh" /></button>
        </div>
        {selecting && <div className="dtw-bulk-toolbar" role="region" aria-label="批量管理关注">
          <span role="status">已选 {selectedIds.length} 条（最多 {MAX_SELECTION} 条）{selectedIds.some(id => !visibleIds.has(id)) && `，其中 ${selectedIds.filter(id => !visibleIds.has(id)).length} 条当前不可见`}</span>
          <button type="button" className="dtw-button dtw-button-small" disabled={disabled || !selectableIds.length} onClick={() => setSelected(new Set(selectableIds.slice(0, MAX_SELECTION)))}>全选筛选结果{selectableIds.length > MAX_SELECTION ? '（前500条）' : ''}</button>
          <button type="button" className="dtw-button dtw-button-small" disabled={disabled || !selectedIds.length} onClick={() => setSelected(new Set())}>清空选择</button>
          {(['top', 'bottom', 'pin', 'unpin'] as const).map(action => <button key={action} type="button" className="dtw-button dtw-button-small"
            disabled={disabled || !state.runtimeReady || !selectedIds.length} onClick={() => void orderCards(action, selectedIds)}>{cardActions[action]}</button>)}
          {controller.suggestTitle && <button type="button" className="dtw-button dtw-button-small" disabled={disabled || !selectedIds.length || !state.runtimeReady} onClick={() => setModal({ type: 'titles', ids: selectedIds, hidden: selectedIds.filter(id => !visibleIds.has(id)) })}>批量智能重命名</button>}
          <button type="button" className="dtw-button dtw-button-danger dtw-button-small" disabled={disabled || !selectedIds.length} onClick={() => { controller.clearError(); setLocalError(undefined); setModal({ type: 'bulk-unfollow', ids: selectedIds }) }}>取消关注所选</button>
          <button type="button" className="dtw-button dtw-button-small" disabled={disabled || !!openingId || !state.runtimeReady || !selectedIds.length || !controller.archiveSessions} onClick={() => requestArchive(selectedIds)}>归档所选</button>
          <span className="dtw-bulk-hint">按分类和工作区分别排序，置顶卡片始终在前。全选包含折叠分组；更改筛选会清空选择。</span>
        </div>}
      </header>
      {!state.connected && <div className="dtw-banner dtw-banner-warning" role="status"><Icon name="warning" /><p>与 DSH 的连接已断开。现有关注仍保留，重新连接后可继续整理。</p><button type="button" className="dtw-text-button" disabled={busy} onClick={() => { void refresh() }}>重新连接</button></div>}
      {state.connected && !state.runtimeReady && <div className="dtw-banner" role="status"><Icon name="refresh" /><p>会话目录正在同步，已有关注记录会继续保留。</p></div>}
      {error && <div className="dtw-banner dtw-banner-error" role="alert"><Icon name="warning" /><p>{error}</p><button type="button" className="dtw-icon-button" aria-label="关闭错误提示" onClick={() => { setLocalError(undefined); controller.clearError(); groupOrder?.clearError() }}><Icon name="close" /></button></div>}
      {(filtered || busy) && <div className="dtw-results" role="status"><span>{filtered ? `显示 ${visible.length} / ${homeRows.length} 条关注` : '正在同步保存…'}</span>{filtered && <button type="button" className="dtw-text-button" onClick={() => { setQuery(''); setWorkspace(''); setStatus(''); setCategory('') }}>清除筛选</button>}</div>}
      {controller.collapseRecent && controller.controlRecent && <RecentSessions control={controller.controlRecent} state={state} watched={watchedIds} disabled={selectionDisabled || selecting || !state.runtimeReady}
        cardProgress={cardProgress}
        onUnfollow={unfollow} onNotice={message => { setNotice(message); setUndo(null) }}
        onRename={session => { controller.clearError(); setLocalError(undefined); setModal({ type: 'rename', sessionId: session.id, title: session.title }) }}
        onArchive={controller.archiveSessions ? session => showArchive([{id: session.id, title: session.title}]) : undefined}
        onIdeaArchive={ideas && onViewIdea && controller.archiveSessions ? session => openSummary({sessionId: session.id, title: session.title.slice(0, 300)}) : undefined}
        onSuggestTitle={controller.suggestTitle && controller.titleModel ? session => {
          controller.clearError(); setLocalError(undefined); setModal({type: 'ai-rename', sessionId: session.id, title: session.title})
        } : undefined}
        onBatchTitle={controller.suggestTitle && controller.titleModel ? (recentId, ids) => setModal({type: 'titles', recentId, ids, hidden: []}) : undefined}
        undoTitle={id => history.has(id) ? () => undoTitle(id) : undefined}
        onOpen={openSession} onAdd={id => void addSessions([id], 'focus')} onCollapse={controller.collapseRecent} />}
      <section className="dtw-board" aria-label="关注会话分类看板" data-layout={layout} data-mode={mode} data-activity={showActivity}
        style={{ gridTemplateColumns: tracks }}>
        {activeColumns.map(column => {
          const columnRows = grouped[column.id]
          const paneRows = column.id === 'waiting' ? columnRows.filter(isWaitingPaneRow) : columnRows.filter(row => !row.mirrored)
          const visibleColumnRows = columnRows.filter(row => visibleIds.has(row.entry.sessionId))
          const collapsed = foldedColumn(column.id)
          const canCollapse = collapsed || activeColumns.some(other => other.id !== column.id && (!compact || other.id !== 'waiting') && !foldedColumn(other.id))
          const headingId = `${searchId}-${column.id}`
          const bodyId = `${headingId}-body`
          const renderGroups = (sourceRows: BoardRow[], pane: 'home' | 'running' | 'waiting', band?: string) => {
            const columnGroups = orderWorkspaceGroups(groupWorkspaces(sourceRows), groupState.data.columns[column.id])
            const sortableGroups = band ? orderWorkspaceGroups(groupWorkspaces(paneRows), groupState.data.columns[column.id]) : columnGroups
            const sortableGroupIds = pane === 'running' ? [] : sortableGroups.map(groupWorkspaceId).filter((id): id is string => !!id)
            const visibleRows = sourceRows.filter(row => visibleIds.has(row.entry.sessionId))
            const sortable = pane !== 'running'
            if (state.loading && !homeRows.length) return <div className="dtw-empty"><Icon name="refresh" /><strong>正在载入关注…</strong></div>
            if (!visibleRows.length) return <div className="dtw-empty"><Icon name={filtered ? 'search' : 'plus'} /><strong>{filtered ? '没有符合筛选的会话' : pane === 'running' ? '当前没有运行中的关注' : pane === 'waiting' ? '暂无需要处理的会话' : '暂无关注'}</strong><p>{filtered ? '调整筛选即可重新显示。' : pane === 'running' ? '运行中的关注会同步出现在这里，原卡片仍留在我的关注。' : '点击上方 ＋ 添加，或拖入卡片。'}</p></div>
            return columnGroups.filter(group => group.rows.some(row => visibleIds.has(row.entry.sessionId))).map(group => {
              const matched = group.rows.filter(row => visibleIds.has(row.entry.sessionId))
              // 按组计算首尾，避免每张卡片都重新遍历整组。筛选隐藏的卡片仍保留位置。
              const boundaries = new Map<boolean, { first: BoardRow; last: BoardRow }>()
              for (const item of (band ? sortableGroups.find(other => other.key === group.key)?.rows ?? group.rows : group.rows)) {
                if (item.mirrored) continue
                const range = boundaries.get(!!item.entry.pinned)
                if (range) range.last = item
                else boundaries.set(!!item.entry.pinned, { first: item, last: item })
              }
              const key = JSON.stringify([column.id, pane, group.key])
              const folded = collapsedGroups.has(key)
              const waitingCount = folded ? matched.filter(row => row.status === 'waiting').length : 0
              const policy = policies.get(key) ?? 'smart'
              const focus = column.id === 'focus'
              const ordered = focus && policy !== 'preview' ? orderByActivity(matched) : matched
              const preview = column.id === 'focus' && state.runtimeReady && !filtered && !selecting
                ? workspacePreview(ordered, policy, activityNow, id => !!noteDrafts[id] || draggingId === id || (!workspaceDialog && openingId === id) || revealed.has(id))
                : ordered
              const hiddenCount = matched.length - preview.length
              const groupBodyId = `${bodyId}-${band ?? pane}-${encodeURIComponent(group.key)}`
              const workspaceId = groupWorkspaceId(group)
              const index = workspaceId ? sortableGroupIds.indexOf(workspaceId) : -1
              const hasDraft = Object.keys(noteDrafts).length > 0
              const sortDisabled = !sortable || disabled || selecting || !!openingId || !state.runtimeReady || !workspaceId || hasDraft || !groupOrder || !groupState.loaded || groupState.loading || sortableGroupIds.length < 2
              const sortReason = pane === 'running' ? '运行中为同步展示，请在我的关注中调整分组顺序' : hasDraft ? '请先保存或取消备注草稿' : !workspaceId ? '工作区尚未确认，暂不支持排序' : !groupState.loaded ? '分组顺序尚未加载，请刷新' : !state.runtimeReady ? '会话目录尚未就绪' : selecting ? '请先退出多选模式' : sortableGroupIds.length < 2 ? '当前分类只有一个工作区分组' : '调整同一分类内的分组顺序'
              const snapshot = (): GroupDragSnapshot => ({ columnId: column.id, sourceId: workspaceId!, workspaceIds: [...sortableGroupIds], expectedOrderRevision: groupState.data.revision, expectedBoardRevision: state.board.revision })
              const dropEdge = groupDrop?.columnId === column.id && groupDrop.workspaceId === workspaceId ? groupDrop.edge : undefined
              const renderGroup = () => <section className={`dtw-workspace-group ${draggingGroup === key ? 'dtw-workspace-group-dragging' : ''} ${dropEdge ? `dtw-group-drop-${dropEdge}` : ''}`} key={key} data-dtw-workspace={group.key} aria-label={group.title}
                onDragOver={event => {
                  const drag = groupDragRef.current
                  if (!drag || drag.columnId !== column.id || disabled || selecting || pane === 'running') return
                  event.preventDefault(); event.stopPropagation()
                  if (!workspaceId || workspaceId === drag.sourceId) { event.dataTransfer.dropEffect = 'none'; setGroupDrop(null); return }
                  event.dataTransfer.dropEffect = 'move'
                  const rect = event.currentTarget.getBoundingClientRect(); const edge = event.clientY < (rect.top + rect.bottom) / 2 ? 'before' : 'after'
                  setGroupDrop(previous => previous?.columnId === column.id && previous.workspaceId === workspaceId && previous.edge === edge ? previous : { columnId: column.id, workspaceId, edge })
                }}
                onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setGroupDrop(null) }}
                onDrop={event => {
                  const drag = groupDragRef.current
                  if (!drag || drag.columnId !== column.id || disabled || selecting || pane === 'running') return
                  event.preventDefault(); event.stopPropagation()
                  if (!workspaceId || workspaceId === drag.sourceId) { clearDrag(); return }
                  const targetIndex = drag.workspaceIds.indexOf(workspaceId)
                  const rect = event.currentTarget.getBoundingClientRect(); const before = event.clientY < (rect.top + rect.bottom) / 2
                  const anchor = before ? workspaceId : drag.workspaceIds[targetIndex + 1]
                  clearDrag(); if (targetIndex >= 0) void reorderGroup(drag, anchor)
                }}>
                <div className="dtw-workspace-group-head" data-smart={focus || undefined}>
                  <button type="button" className="dtw-workspace-heading" aria-expanded={!folded} aria-controls={groupBodyId} draggable={!sortDisabled} title={`${group.title}；${sortDisabled ? sortReason : '拖动组头可在本分类内排序'}`} onDragStart={event => {
                    if (sortDisabled) { event.preventDefault(); return }
                    event.stopPropagation(); draggingRef.current = null; groupDragRef.current = snapshot(); setDraggingGroup(key)
                    event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('application/x-dtw-workspace-group', 'group')
                  }} onDragEnd={clearDrag} onClick={() => setCollapsedGroups(previous => { const next = new Set(previous); if (next.has(key)) next.delete(key); else next.add(key); return next })}>
                    <Icon name={folded ? 'expand' : 'down'} /><Icon name="folder" /><span className="dtw-workspace-name">{group.title}</span>
                    {waitingCount > 0 && <span className="dtw-reply-count">{waitingCount} 待回应</span>}
                    {!focus && <span className="dtw-workspace-count">{filtered ? `${matched.length} / ${group.rows.length}` : group.rows.length}</span>}
                  </button>
                  {focus && <button type="button" className="dtw-workspace-count dtw-ws-count" aria-haspopup="dialog" disabled={selectionDisabled || selecting} title="查看全部关注会话" aria-label={`查看「${group.title}」全部 ${group.rows.length} 条关注会话`} onClick={() => openWorkspace(group)}>{filtered ? `${matched.length} / ${group.rows.length}` : group.rows.length}</button>}
                  {sortable && <>
                    <button type="button" className="dtw-icon-button dtw-workspace-sort" aria-label={`上移「${column.title}」中的「${group.title}」分组`} title={sortDisabled ? sortReason : '上移分组'} disabled={sortDisabled || index <= 0} onClick={() => { void reorderGroup(snapshot(), sortableGroupIds[index - 1]) }}><Icon name="up" /></button>
                    <button type="button" className="dtw-icon-button dtw-workspace-sort" aria-label={`下移「${column.title}」中的「${group.title}」分组`} title={sortDisabled ? sortReason : '下移分组'} disabled={sortDisabled || index < 0 || index >= sortableGroupIds.length - 1} onClick={() => { void reorderGroup(snapshot(), sortableGroupIds[index + 2]) }}><Icon name="down" /></button>
                  </>}
                </div>
                <div className="dtw-cards" id={groupBodyId} hidden={folded}>
                  {preview.map(renderCard)}
                  {hiddenCount > 0 && <button type="button" className="dtw-text-button dtw-focus-more" aria-haspopup="dialog" disabled={selectionDisabled || selecting}
                    onClick={() => openWorkspace(group)}>查看全部 {group.rows.length} 条<Icon name="expand" /></button>}
                </div></section>
              const renderCard = (row: BoardRow) => <SessionCard
                    progress={!row.mirrored && cardProgress(row.entry.sessionId, row.title)} autoSummary={!!state.board.settings.autoCompleteSummary}
                    activity={!!band}
                    selecting={selecting} selected={selected.has(row.entry.sessionId)} onSelect={() => toggleSelected(row.entry.sessionId)}
                    draft={noteDrafts[row.entry.sessionId] ?? null} setDraft={draft => setNoteDrafts(previous => { const next = { ...previous }; if (draft) next[row.entry.sessionId] = draft; else delete next[row.entry.sessionId]; return next })}
                    key={`${pane}-${row.entry.sessionId}`} row={row} range={state.runtimeReady ? boundaries.get(!!row.entry.pinned) : undefined} busy={disabled} opening={openingId === row.entry.sessionId} dragging={draggingId === row.entry.sessionId && !row.mirrored}
                    dropBefore={!row.mirrored && drop?.columnId === column.id && drop.targetSessionId === row.entry.sessionId && drop.edge === 'before'}
                    dropAfter={!row.mirrored && drop?.columnId === column.id && drop.targetSessionId === row.entry.sessionId && drop.edge === 'after'}
                    onOpen={() => { void openSession(row.entry.sessionId) }} onUnfollow={() => { void unfollow(row.entry.sessionId) }}
                    onMove={(columnId, beforeSessionId) => { void move(row.entry.sessionId, columnId, beforeSessionId) }}
                    onOrder={action => { void orderCards(action, [row.entry.sessionId]) }}
                    onArchive={controller.archiveSessions ? () => requestArchive([row.entry.sessionId]) : undefined}
                    onIdeaArchive={ideas && onViewIdea && controller.archiveSessions ? () => openSummary({ sessionId: row.entry.sessionId, title: row.title.slice(0, 300) }) : undefined}
                    onRename={() => { controller.clearError(); setLocalError(undefined); setModal({ type: 'rename', sessionId: row.entry.sessionId, title: row.title }) }}
                    onBatchTitle={controller.suggestTitle ? () => { clearDrag(); setSelecting(true); setSelected(new Set([row.entry.sessionId])) } : undefined}
                    onUndoTitle={history.has(row.entry.sessionId) ? () => undoTitle(row.entry.sessionId) : undefined}
                    onSuggestTitle={controller.suggestTitle && controller.titleModel ? () => {
                      controller.clearError(); setLocalError(undefined)
                      setModal({ type: 'ai-rename', sessionId: row.entry.sessionId, title: row.session?.title ?? row.title })
                    } : undefined}
                    onNote={(note, expectedVersion) => command({ type: 'note', sessionId: row.entry.sessionId, note, expectedVersion })}
                    onNotice={message => { setNotice(message); setUndo(null) }}
                    onDragStart={event => {
                      if (row.mirrored || disabled || (event.target instanceof Element && event.target.closest('button, input, select, textarea, summary, details'))) { event.preventDefault(); return }
                      draggingRef.current = row.entry.sessionId; setDraggingId(row.entry.sessionId)
                      event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('application/x-dtw-session', row.entry.sessionId)
                    }} onDragEnd={clearDrag}
                  />
              const singleRun = compact && band === 'running' && visibleColumnRows.length === 1 && !folded && !hasDraft && !matched[0].entry.note
              return band && (singleRun || matched.every(row => row.mirrored)) ? matched.map(renderCard) : renderGroup()
            })
          }
          const uniqueCount = (items: BoardRow[]) => new Set(items.map(row => row.entry.sessionId)).size
          const columnHandlers = {
            onDragOver: (event: DragEvent<HTMLElement>) => {
              if (disabled || selecting) return
              if (event.target instanceof Element && event.target.closest('[data-dtw-pane="running"][data-mirror-only]')) {
                event.preventDefault(); event.dataTransfer.dropEffect = 'none'; setDrop(null); setGroupDrop(null); return
              }
              if (groupDragRef.current) {
                if (groupDragRef.current.columnId === column.id) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setGroupDrop(null); updateDrop({ columnId: column.id }) }
                return
              }
              if (!draggingRef.current) return
              event.preventDefault(); event.dataTransfer.dropEffect = 'move'; updateDrop(dropPosition(event, column.id))
            },
            onDragLeave: (event: DragEvent<HTMLElement>) => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDrop(null) },
            onDrop: (event: DragEvent<HTMLElement>) => {
              if (disabled || selecting) return
              if (event.target instanceof Element && event.target.closest('[data-dtw-pane="running"][data-mirror-only]')) { event.preventDefault(); clearDrag(); return }
              const group = groupDragRef.current
              if (group) { if (group.columnId === column.id) { event.preventDefault(); const anchor = groupDropAnchor(event, group); clearDrag(); void reorderGroup(group, anchor) }; return }
              if (!draggingRef.current) return
              event.preventDefault(); const sessionId = draggingRef.current; const position = dropPosition(event, column.id); clearDrag(); if (sessionId !== position.beforeSessionId) void move(sessionId, position.columnId, position.beforeSessionId)
            },
          }
          if (column.id === 'waiting') {
            const bands = activitySections(visibleColumnRows)
            const single = visibleColumnRows.length === 1 ? visibleColumnRows[0] : undefined
            const strip = compact && single?.status === 'running' && (single.mirrored || (!single.entry.note && !Object.keys(noteDrafts).length && !collapsedGroups.has(JSON.stringify(['waiting','waiting',workspaceKey(single)]))))
            const heading = strip ? '运行中' : '待我回应与实时动态'
            return <section key={column.id} data-dtw-column="waiting" data-collapsed={collapsed} data-strip={strip && !collapsed}
              className={`dtw-column dtw-activity ${collapsed && !compact ? 'dtw-column-collapsed' : ''} ${drop?.columnId === column.id ? 'dtw-column-dropping' : ''}`}
              aria-labelledby={headingId} {...columnHandlers}>
              <header className="dtw-column-head">
                <h2 id={headingId} title="含手动放入「等我处理」的会话">{heading}</h2>
                <span className="dtw-column-count">{filtered ? `${visibleColumnRows.length} / ${columnRows.length}` : columnRows.length}</span>
                <button type="button" className="dtw-icon-button dtw-column-toggle" disabled={!canCollapse} aria-label={`${collapsed ? '展开' : '折叠'}「等我处理」`} title={collapsed ? '展开动态' : '折叠动态'} aria-expanded={!collapsed} aria-controls={bodyId} onClick={() => toggleColumn(column.id)}><Icon name={collapsed || compact ? (collapsed ? 'down' : 'up') : 'collapse'} /></button>
                {!collapsed && <button type="button" className="dtw-icon-button dtw-column-add" aria-label="添加到「等我处理」" title="会话管理" disabled={disabled || !state.runtimeReady} onClick={() => setModal({ type: 'add', columnId: 'waiting' })}><Icon name="plus" /></button>}
              </header>
              <div className="dtw-column-body" id={bodyId} hidden={collapsed}>
                {!bands.length && <div className="dtw-activity-empty">{dragTarget ? '拖到这里，加入等我处理' : filtered ? '没有符合筛选的动态' : '暂无待处理会话，可拖入卡片'}</div>}
                {bands.map(section => <section className="dtw-band" key={section.key} data-dtw-pane={section.key} data-mirror-only={section.rows.every(row => row.mirrored) || undefined} aria-labelledby={`${headingId}-${section.key}`}>
                  <h3 id={`${headingId}-${section.key}`} className={strip ? 'dtw-sr-only' : 'dtw-band-head'}><i aria-hidden="true" />{section.label}<span>{section.rows.length}</span></h3>
                  <div className="dtw-workspace-groups">{renderGroups(section.rows, section.rows.every(isRunningMirror) ? 'running' : 'waiting', section.key)}</div>
                </section>)}
              </div>
            </section>
          }
          const focusKeys = new Set<string>()
          if (column.id === 'focus' && !collapsed) {
            for (const row of visibleColumnRows) {
              if (!row.mirrored) focusKeys.add(JSON.stringify([column.id, 'home', workspaceKey(row)]))
            }
          }
          const allFolded = [...focusKeys].every(key => collapsedGroups.has(key))
          const foldLabel = allFolded ? '全部展开' : '全部收起'
          return <section key={column.id} data-dtw-column={column.id} data-collapsed={collapsed} className={`dtw-column dtw-column-${column.id} ${collapsed ? 'dtw-column-collapsed' : ''} ${drop?.columnId === column.id ? 'dtw-column-dropping' : ''}`} aria-labelledby={headingId} {...columnHandlers}>
            <header className="dtw-column-head">
              <h2 id={headingId} title={column.description}>{column.title}</h2>
              <span className="dtw-column-count" aria-label={`共 ${uniqueCount(visibleColumnRows)} 条`}>{filtered ? `${uniqueCount(visibleColumnRows)} / ${uniqueCount(columnRows)}` : uniqueCount(columnRows)}</span>
              {column.id === 'focus' && !collapsed && <button type="button" className="dtw-text-button dtw-organize" disabled={selectionDisabled || selecting || !state.runtimeReady}
                onClick={() => { controller.clearError(); setLocalError(undefined); setModal({ type: 'organize' }) }}>整理关注</button>}
              {focusKeys.size > 0 && <button type="button" className="dtw-text-button dtw-fold-groups" aria-controls={bodyId}
                title={`${foldLabel}${filtered ? '筛选出的' : '「我的关注」中的'}工作区分组`}
                onClick={() => setCollapsedGroups(previous => {
                  const next = new Set(previous)
                  for (const key of focusKeys) {
                    if (allFolded) next.delete(key)
                    else next.add(key)
                  }
                  return next
                })}>{foldLabel}</button>}
              <button type="button" className="dtw-icon-button dtw-column-toggle" disabled={!canCollapse} aria-label={`${collapsed ? '展开' : '折叠'}「${column.title}」`} title={canCollapse ? `${collapsed ? '展开' : '折叠'}分类` : '至少保留一个展开的分类'} aria-expanded={!collapsed} aria-controls={bodyId} onClick={() => toggleColumn(column.id)}><Icon name={collapsed ? 'expand' : 'collapse'} /></button>
              {!collapsed && <button type="button" className="dtw-icon-button dtw-column-add" aria-label={`添加到「${column.title}」`} title="会话管理" disabled={disabled || !state.runtimeReady} onClick={() => setModal({ type: 'add', columnId: column.id })}><Icon name="plus" /></button>}
            </header>
            <div className="dtw-column-body" id={bodyId} hidden={collapsed}>
              <div className="dtw-workspace-groups">{renderGroups(paneRows, 'home')}</div>
            </div>
          </section>
        })}
      </section>
    </main>
    {(notice || undo) && <aside ref={toast} className="dtw-toast" role="status" aria-live="polite"
      onPointerOver={event => { if (event.pointerType !== 'touch') setToastHovered(true) }}
      onPointerOut={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setToastHovered(false)
      }}
      onFocus={() => setToastFocused(true)}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setToastFocused(false) }}>
      <span>{notice}</span>
      {undo && <button className="dtw-text-button" type="button" disabled={disabled || modal !== null} onClick={() => { void restore() }}><Icon name="undo" />撤销取消关注</button>}
      <button type="button" className="dtw-icon-button" aria-label="关闭操作提示" disabled={modal !== null || busy} onClick={dismissToast}><Icon name="close" /></button>
    </aside>}
    {modal?.type === 'completed' && <CompletedDrawer rows={completedRows} disabled={disabled} busy={busy} openingId={openingId} error={error}
      undoTitle={id => history.has(id) ? () => undoTitle(id) : undefined}
      onClose={closeModal} onOpen={id => { void openSession(id) }} onResume={id => { void move(id, 'focus') }} />}
    {modal?.type === 'placement-help' && <Dialog title="归位说明" description="按当前进度整理会话，按可复用内容整理随记。" busy={false} onClose={() => setModal(null)}>
      <dl className="dtw-placement-rules">
        <div><dt>暂时搁置</dt><dd>当前阶段还没做完，决定先停一停。</dd></div>
        <div><dt>阶段完成</dt><dd>当前阶段已收尾，以后可能接着做或回顾原会话。</dd></div>
        <div><dt>随记</dt><dd>想单独留下的点子、初步思路或结论摘要，方便以后查找和继续讨论。</dd></div>
      </dl>
      <footer className="dtw-dialog-footer"><button type="button" className="dtw-button dtw-button-primary" onClick={() => setModal(null)}>知道了</button></footer>
    </Dialog>}
    {modal?.type === 'summaries' && <Dialog title="摘要任务" description="查看后台生成进度、待确认草稿和自动完成结果。" busy={false} onClose={closeModal} className="dtw-dialog-add">
      <div className="dtw-session-options">
        {summaryError && <p role="alert">{summaryError}</p>}
        {!summaries.tasks.length && !summaryError && <p role="status">暂无摘要任务。可从会话卡片的更多操作发起。</p>}
        {summaries.tasks.map(task => <article key={task.ideaId} className="dtw-removed-item">
          <div className="dtw-removed-main"><strong className="dtw-option-title">{task.title}</strong><p className="dtw-option-meta">{task.status === 'ready' && task.completionError ? '自动完成失败' : summaryTaskLabel[task.status]}</p></div>
          <div className="dtw-removed-actions"><button type="button" className="dtw-button dtw-button-small" onClick={() => setModal({ type: 'idea-archive', target: task })}>{task.status === 'ready' ? '查看草稿' : '查看任务'}</button>
            {!summaryIsActive(task) && ideas && <button type="button" className="dtw-button dtw-button-small" disabled={!state.connected || !!discardingSummary} onClick={() => {
              setDiscardingSummary(task.ideaId)
              void ideas.discardSummary(task.ideaId).then(acceptSummaries, () => setSummaryError('移除摘要任务失败，请重试。')).finally(() => setDiscardingSummary(undefined))
            }}>移除任务</button>}
          </div>
        </article>)}
      </div>
      <footer className="dtw-dialog-footer"><button type="button" className="dtw-button" disabled={!state.connected} onClick={() => { void refreshSummaries() }}>刷新</button><button type="button" className="dtw-button" onClick={closeModal}>关闭</button></footer>
    </Dialog>}
    {workspaceDialog && <WorkspaceFocus name={workspaceDialog.title} rows={grouped.focus.filter(row => !row.mirrored && workspaceKey(row) === workspaceDialog.key)}
      revision={state.board.revision} disabled={disabled || !state.runtimeReady || !!openingId} busy={busy || !!openingId} error={error}
      close={() => { setWorkspaceDialog(undefined); setLocalError(undefined) }} open={openSession} command={command}
      pin={row => { void orderCards(row.entry.pinned ? 'unpin' : 'pin', [row.entry.sessionId]) }}
      archive={controller.archiveSessions && (ids => controller.archiveSessions!(ids))}
      summary={summaryDialog && controller.archiveSessions ? { auto: !!state.board.settings.autoCompleteSummary, start: target => { void startSummary(target) }, render: summaryDialog } : undefined} />}
    {modal?.type === 'idea-archive' && summaryDialog?.(modal.target, closeModal)}
    {modal?.type === 'add' && <AddDialog sessions={state.sessions} watchedIds={watchedIds} initialColumn={modal.columnId} busy={busy || !!openingId} openingId={openingId} onOpen={openSession}
      onArchive={controller.archiveSessions && (id => controller.archiveSessions!([id]))} onRestore={controller.unarchiveSession && (id => controller.unarchiveSession!(id))}
      offline={!state.connected} runtimeReady={state.runtimeReady} error={error} onClose={closeModal} onRefresh={() => { void refresh() }} onAdd={addSessions} />}
    {modal?.type === 'organize' && <OrganizeFocus rows={rows} now={activityNow} revision={state.board.revision} disabled={disabled || !state.runtimeReady} busy={busy} error={error} close={closeModal} command={command}
      summary={summaryDialog && controller.archiveSessions ? {
        auto: !!state.board.settings.autoCompleteSummary, render: summaryDialog, start: target => { void startSummary(target) },
        status: id => { const task = summaries.tasks.find(item => item.sessionId === id); return task && summaryTaskLabel[task.status] },
      } : undefined}
      archive={controller.archiveSessions && (ids => {
        const byId = new Map(rows.filter(row => !row.mirrored).map(row => [row.entry.sessionId, row]))
        showArchive(ids.map(id => { const row = byId.get(id)!; return { id, title: row.title, reviewedAt: activityTime(row) } }))
      })} />}
    {modal?.type === 'settings' && <Dialog title="工作台设置" description="设置新会话默认模型、自动纳入、看板显示、聊天头像和背景。" busy={busy} onClose={closeModal} className="dtw-dialog-settings">
      <div className="dtw-settings">
        <section>
          <strong>工作区展示</strong>
          <p>每个工作区默认按最近活跃排序，预览 5 条普通会话，置顶和待处理会话额外显示。选择「手动排序」可按原顺序查看。设置仅保存在本机。</p>
          {policyWarning && <p role="alert">本机存储不可用，本次设置只在当前面板有效。</p>}
          {!grouped.focus.length && <p>关注会话后可在这里设置对应工作区。</p>}
          {groupWorkspaces(grouped.focus).map(group => {
            const key = JSON.stringify(['focus', 'home', group.key])
            return <label key={key} className="dtw-policy"><span>{group.title}</span><select disabled={!state.runtimeReady || !groupWorkspaceId(group)} aria-label={`${group.title}展示策略`} value={policies.get(key) ?? 'smart'} onChange={event => {
              const mode = event.target.value as FocusPolicy
              changePolicy(key, mode)
              setCollapsedGroups(previous => { const next = new Set(previous); if (mode === 'collapsed') next.add(key); else next.delete(key); return next })
              setRevealed(previous => { const next = new Set(previous); for (const row of group.rows) next.delete(row.entry.sessionId); return next })
            }}>{(['smart', 'preview', '3', '7', '30', 'collapsed'] as const).map(mode => <option key={mode} value={mode}>{policyLabels[mode]}</option>)}</select></label>
          })}
        </section>
        <DefaultModelSettings workspaces={controller.modelWorkspaces} overrides={state.board.workspaceModels} selection={state.board.settings.defaultModelSelection} enabled={state.board.settings.lockDefaultModel}
          disabled={disabled} connected={state.connected} loadCatalog={controller.loadModelCatalog} command={command} />
        {controller.suggestTitle && <TitleSettings value={state.board.titleOptions} disabled={disabled} command={command} />}
        {controller.controlRecent && <RecentSettings state={state} control={controller.controlRecent} />}
        <DiagramSettings />
        <section>
          <strong>自动纳入</strong>
          <p>开启后，普通会话开始新一轮时加入「我的关注」，包括已有会话续聊。只打开查看不会纳入，也不会回扫历史；关闭时保留已有关注。</p>
          <div className="dtw-auto">
            <span className="dtw-auto-title" id={autoId}>{state.board.settings.autoCollect ? '已开启，新一轮自动关注' : '已关闭，仅手动关注'}</span>
            <button type="button" role="switch" className="dtw-switch" aria-label="自动纳入会话" aria-checked={state.board.settings.autoCollect} aria-describedby={autoId} disabled={disabled} onClick={() => {
              const autoCollect = !state.board.settings.autoCollect
              void (async () => { if (await command({ type: 'settings', autoCollect })) setNotice(autoCollect ? '已开启自动纳入，新的会话轮次会加入我的关注。' : '已关闭自动纳入，已有关注记录保留。') })()
            }}><span /></button>
          </div>
        </section>
        <section>
          <strong>侧聊自动纳入</strong>
          <p>开启后，侧聊开始新一轮时加入「我的关注」，卡片标记为「侧聊」。此设置独立于普通会话的自动纳入。</p>
          <div className="dtw-auto">
            <span className="dtw-auto-title">{state.board.settings.autoCollectSidechat ? '已开启' : '已关闭'}</span>
            <button type="button" role="switch" className="dtw-switch" aria-label="侧聊自动纳入" aria-checked={state.board.settings.autoCollectSidechat} disabled={disabled} onClick={() => {
              void command({ type: 'sidechatSettings', enabled: !state.board.settings.autoCollectSidechat })
            }}><span /></button>
          </div>
        </section>
        <section>
          <strong>中间列同步展示</strong>
          <p>开启后，「我的关注」里运行中、等待回应、完成未读会同时出现在中间列，原卡片不离开。关闭后，中间列只保留你手动放入「等我处理」的会话。暂时搁置和阶段完成不参与同步。</p>
          <div className="dtw-auto">
            <span className="dtw-auto-title" id={mirrorId}>{state.board.settings.mirrorActivity ? '已开启，活动会话同步出现在中间列' : '已关闭，中间列只显示手动放入的会话'}</span>
            <button type="button" role="switch" className="dtw-switch" aria-label="中间列同步展示活动会话" aria-checked={state.board.settings.mirrorActivity} aria-describedby={mirrorId} disabled={disabled} onClick={() => {
              const enabled = !state.board.settings.mirrorActivity
              void (async () => { if (await command({ type: 'mirrorActivity', enabled })) setNotice(enabled ? '已开启中间列同步展示；关注原卡片不会消失。' : '已关闭中间列同步展示，中间列只保留手动放入的会话。') })()
            }}><span /></button>
          </div>
        </section>
        <section>
          <strong>摘要生成后自动保存并归档</strong>
          <p>开启后，从卡片发起「存为随记并归档」会直接后台处理，保存成功后自动归档。点击卡片进度或「摘要任务」可查看详情和重试失败的步骤。</p>
          <div className="dtw-auto">
            <span className="dtw-auto-title">{state.board.settings.autoCompleteSummary ? '已开启' : '已关闭'}</span>
            <button type="button" role="switch" className="dtw-switch" aria-label="摘要生成后自动保存并归档" aria-checked={state.board.settings.autoCompleteSummary} disabled={disabled} onClick={() => {
              void command({ type: 'autoCompleteSummary', enabled: !state.board.settings.autoCompleteSummary })
            }}><span /></button>
          </div>
        </section>
        <h3 className="dtw-chat-heading">聊天外观</h3>
        <ChatAvatarSettings value={state.board.settings.chatAvatars} disabled={disabled} save={value => command({ type: 'chatAvatars', value })} />
        <ChatMarkerSettings value={state.board.settings.chatMarkers} disabled={disabled} save={value => command({ type: 'chatMarkers', value })} />
        <section>
          <strong>聊天背景</strong>
          <p>独立保存背景偏好，不依赖外部主题插件。默认关闭，仅浅色模式生效。</p>
          <ChatBackgroundSettings embedded value={state.board.settings.chatBackground} busy={busy} disabled={disabled} error={error} onSave={async value => {
            if (!await command({ type: 'chatBackground', value })) return false
            setNotice(value.enabled ? '聊天背景已保存，返回原生对话查看；深色模式保持原样。' : '已关闭自定义背景，恢复宿主或其他已启用主题的背景。'); return true
          }} />
        </section>
        <section>
          <strong>使用帮助</strong>
          <div className="dtw-rules">
            <section><strong>打开原对话</strong><p>点击卡片标题回到 DSH 原会话，继续使用原生输入与所有现有入口。</p></section>
            <section><strong>整理与排序</strong><p>点击组头可折叠，拖动组头或使用箭头可调整本列分组顺序。卡片菜单支持固定置顶、取消置顶、顶部、底部及上下移动。置顶区和普通区分别排序，筛选隐藏的卡片也参与排序。多选时按分类和工作区分别移动，保留原有先后顺序。拖拽可在组内调整顺序或跨分类移动，保留置顶状态和所属工作区。工作台排序不改变原生侧栏。</p></section>
            <section><strong>折叠分类</strong><p>分类标题旁的箭头可收起或展开该列，至少保留一个展开分类。向折叠列拖入卡片后会展开，折叠只改变显示布局。</p></section>
            <section><strong>归档会话</strong><p>确认一次即可归档，不强制停止运行。全部成功后自动关闭，有异常时显示明细。可在会话管理中恢复。</p></section>
            <section><strong>归档即自动取消关注</strong><p>原会话归档后自动移入已取消关注，已有归档关注也会处理。保留原分类与已保存备注；恢复归档后不会自动重新关注，需手动恢复。未就绪或缺失不视为归档。</p></section>
            <section><strong>取消关注后自动跳过</strong><p>取消关注后可从顶部「更多 → 已取消关注」查看或恢复，分类、已保存备注与可恢复的顺序会保留。升级前的历史记录仅保留 ID，恢复至我的关注。原会话仍在原工作区，自动纳入会跳过排除项，不会停止、归档或删除原会话。</p></section>
            <section><strong>中间列</strong><p>动态区依次展示等待回应、完成未读、运行中和手动待处理。无待处理且最多一条运行时自动切换到双栏；可在筛选栏固定布局。默认同步开启，原卡片不离开「我的关注」；可在设置中关闭。暂时搁置和阶段完成不参与同步。中间列的同步卡片用于查看，分类和排序仍以「我的关注」原卡片为准。</p></section>
            <section><strong>复制名称和 ID</strong><p>卡片右下角三个点菜单可复制 Session ID，或同时复制名称和 ID，格式与左侧会话列表右键菜单一致。名称为空时只复制 ID。</p></section>
            <section><strong>状态与备注</strong><p>自动展示不修改人工分类、顺序或备注。「完成未读」沿用 DSH 的页面内存提醒，不代表任务验收完成。长备注可展开，编辑入口在卡片的「更多操作」中。</p></section>
          </div>
        </section>
      </div>
      <footer className="dtw-dialog-footer"><button type="button" className="dtw-button dtw-button-primary" disabled={busy} onClick={closeModal}>完成</button></footer>
    </Dialog>}
    {modal?.type === 'archive' && <Dialog title={modal.result ? '归档结果' : modal.targets.length === 1 ? '归档会话' : `归档 ${modal.targets.length} 条会话`} description={modal.fromRemoved ? '保留取消关注记录，可在会话管理中恢复。' : '归档后取消关注，可在会话管理中恢复。不会强制停止运行。'} busy={busy} onClose={closeModal}>
      <div className="dtw-bulk-preview">
        {modal.result ? <><p role="status">已归档 {modal.result.items.filter(item => item.ok).length} 条，失败 {modal.result.items.filter(item => !item.ok).length} 条。</p><ul>{modal.result.items.map(item => <li key={item.sessionId}><strong>{item.title}</strong>：{item.message}</li>)}</ul>{modal.result.syncWarning && <p role="alert">{modal.result.syncWarning}</p>}</> : <ul>{modal.targets.map(target => <li key={target.id}>{target.title}</li>)}</ul>}
        {error && <p role="alert">{error}</p>}
        {!state.connected && <p role="status">连接已断开，请恢复连接后重试。</p>}
      </div>
      <footer className="dtw-dialog-footer"><button type="button" className="dtw-button" disabled={busy} onClick={closeModal}>{modal.fromRemoved ? '返回已取消关注' : modal.result ? '关闭' : '取消'}</button>
        {(!modal.result || modal.result.items.some(item => !item.ok)) && <button type="button" className="dtw-button dtw-button-primary" disabled={disabled || !controller.archiveSessions} onClick={() => { void submitArchive() }}>{busy ? '正在归档…' : modal.result ? '重试失败项' : '确认归档'}</button>}
      </footer>
    </Dialog>}
    {modal?.type === 'bulk-unfollow' && <Dialog title="批量取消关注" description={`将取消 ${modal.ids.length} 条所选会话的关注，不会停止、归档或删除原会话。可从「已取消关注」恢复。`} busy={busy} onClose={closeModal}>
      <div className="dtw-bulk-preview"><ul>{modal.ids.map(id => <li key={id}>{rows.find(row => row.entry.sessionId === id)?.title ?? id}</li>)}</ul>
        {error && <p role="alert">{error}</p>}
        {!state.connected && <p role="status">连接已断开，恢复后可重试。</p>}
      </div>
      <footer className="dtw-dialog-footer"><button type="button" className="dtw-button" disabled={busy} onClick={closeModal}>返回</button><button type="button" className="dtw-button dtw-button-danger" disabled={disabled} onClick={() => { const ids = modal.ids; void (async () => {
        if (await command({ type: 'unfollowMany', sessionIds: ids })) {
          setSelected(new Set()); setSelecting(false); setModal(null); setUndo(null)
          setNotice('批量取消关注已保存；原会话保留，可从「已取消关注」恢复。已被其他窗口取消的记录自动跳过。')
        }
      })() }}>{busy ? '正在保存…' : `确认取消 ${modal.ids.length} 条关注`}</button></footer>
    </Dialog>}
    {modal?.type === 'titles' && <TitleBatch controller={controller} ids={modal.ids} trigger={modal.trigger} recentId={modal.recentId} hidden={modal.hidden} onClose={closeModal} />}
    {modal?.type === 'undo-title' && <Dialog title="撤销智能重命名" description="仅在当前名称仍与上次保存一致时恢复。" busy={busy} onClose={closeModal}>
      <div className="dtw-rename-form"><p>{modal.record.applied} → {modal.record.previous}</p>{error && <p role="alert">{error}</p>}</div>
      <footer className="dtw-dialog-footer"><button type="button" className="dtw-button" disabled={busy} onClick={closeModal}>取消</button>
        <button type="button" className="dtw-button dtw-button-primary" disabled={disabled} onClick={async () => {
          const { sessionId, applied, previous } = modal.record
          if (await perform(() => controller.renameSession(sessionId, previous, applied, { undo: true }))) { setModal(null); setNotice('已恢复原会话名。') }
        }}>确认恢复</button></footer>
    </Dialog>}
    {modal?.type === 'ai-rename' && <TitleDialog controller={controller} sessionId={modal.sessionId} original={modal.title}
      busy={busy} disabled={disabled} error={error} onClose={closeModal} onSave={async title => {
        if (await perform(() => controller.renameSession(modal.sessionId, title, modal.title))) {
          setModal(null); setNotice('会话名已更新。'); setUndo(null)
        }
      }} />}
    {modal?.type === 'rename' && <Dialog title="修改会话名" description="保存后同步更新 DSH 原生会话名称。" busy={busy} onClose={closeModal}>
      <form className="dtw-rename-form" onSubmit={event => {
        event.preventDefault()
        if (disabled || !modal.title.trim()) return
        void (async () => {
          if (await perform(() => controller.renameSession(modal.sessionId, modal.title))) { setModal(null); setNotice('会话名已更新。'); setUndo(null) }
        })()
      }}>
        <label>会话名<input data-dtw-initial-focus aria-label="会话名" value={modal.title} disabled={busy} autoComplete="off" onFocus={event => event.currentTarget.select()} onChange={event => { setModal({ ...modal, title: event.target.value }); controller.clearError(); setLocalError(undefined) }} onKeyDown={event => { event.stopPropagation(); if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault() }} /></label>
        {error && <p role="alert" className="dtw-inline-warning">{error}</p>}
        {!state.connected && <p role="status">连接已断开，恢复后可重试；当前输入已保留。</p>}
        <footer className="dtw-dialog-footer"><button type="button" className="dtw-button" disabled={busy} onClick={closeModal}>取消</button><button type="submit" className="dtw-button dtw-button-primary" disabled={disabled || !modal.title.trim()}>{busy ? '保存中…' : '保存名称'}</button></footer>
      </form>
    </Dialog>}
    {modal?.type === 'removed' && <Dialog title="已取消关注" description={`共 ${state.board.excludedSessionIds.length} 条，可恢复关注或归档原对话。`} busy={busy} onClose={closeModal} className="dtw-dialog-add">
      <RemovedList onUnarchive={controller.unarchiveSession && (id => controller.unarchiveSession!(id))} state={state} busy={busy} error={error} openingId={openingId} onRestore={restoreRemoved} onOpen={openSession} onRefresh={refresh}
        onArchive={controller.archiveSessions ? (id, title) => showArchive([{ id, title }], true) : undefined} />
      <footer className="dtw-dialog-footer"><button type="button" className="dtw-button" disabled={busy} onClick={closeModal}>返回看板</button></footer>
    </Dialog>}

  </div>
}
