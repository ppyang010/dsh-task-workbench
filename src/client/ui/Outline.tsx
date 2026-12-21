import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { TurnActions } from '../turn-actions.ts'
import { RPC_NAMESPACE } from '../../shared/model.ts'
import { answerPreview, exactTurn, headings, matchTurn, mergeTurns, outlineMode, type Heading, type Turn } from '../../shared/outline.ts'
import { locate, reading, viewport, type Place } from '../outline-navigation.ts'
import { HEADER_SLOT } from '../header-entry.tsx'

const kind = 'dtw-outline'
const tabId = 'ppyang010-task-workbench-outline'
const seat = 'sidebar.right.pane.tab'
const empty: Turn[] = []
interface Props {
  actions: TurnActions
  sessionId: string
  shown: boolean
  previews: Turn[]
  load(seq: number): Promise<unknown>
  fetchRows(signal: AbortSignal): Promise<{ rows: Turn[]; partial: boolean }>
}

function Outline({ sessionId, shown, previews, load, fetchRows, actions }: Props) {
  const marks = useSyncExternalStore(actions.subscribe, () => actions.snapshot(sessionId))
  const [stars, setStars] = useState(false)
  const mode = useSyncExternalStore(actions.subscribe, actions.getMode)
  const [query, setQuery] = useState('')
  const [full, setFull] = useState<Turn[]>(empty)
  const [loading, setLoading] = useState(true)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [version, refresh] = useState(0)
  const [current, setCurrent] = useState<number>()
  const [follow, setFollow] = useState(true)
  const [opened, setOpened] = useState(new Set<number>())
  const [foldedHits, setFoldedHits] = useState(new Set<number>())
  const [stack, setStack] = useState<Place[]>([])
  const [busy, setBusy] = useState<number>()
  const list = useRef<HTMLDivElement>(null)
  const job = useRef<AbortController>()
  const last = previews.at(-1)
  // 原生看板收起后可能仍挂载。仅在可见时读取，重新展开且轮次未变化时复用结果。
  const revision = useMemo(() => ({ sessionId, turn: last?.turn, response: last?.response, version }), [sessionId, last?.turn, last?.response, version])
  const loaded = useRef<typeof revision>()
  useEffect(() => {
    if (shown) void actions.update({type:'list', sessionId}).catch(actions.report)
  }, [actions, sessionId, shown, version])
  useEffect(() => {
    if (!shown || loaded.current === revision) return
    const abort = new AbortController()
    const timer = setTimeout(() => {
      void fetchRows(abort.signal).then(result => {
        if (abort.signal.aborted) return
        loaded.current = revision
        setFull(result.rows)
        setStatus(result.partial ? '较早轮次仅搜索预览' : '')
      }).catch(() => {
        if (!abort.signal.aborted) setStatus(full.length ? '刷新失败，保留上次读取的内容' : '仅展示原生预览，可刷新重试')
      }).finally(() => { if (!abort.signal.aborted) setLoading(false) })
    }, 200)
    return () => { clearTimeout(timer); abort.abort() }
  }, [shown, revision])
  const rows = useMemo(() => mergeTurns(previews, full), [previews, full])
  const answers = useMemo(() => mode === 'preview' ? new Map(rows.map(row => [row.turn, answerPreview(row.response)])) : undefined, [rows, mode])
  const key = query.trim().toLowerCase()
  const exact = exactTurn(key)
  const count = useMemo(() => rows.filter(row => marks.get(row.turn)?.starred).length, [rows, marks])
  const tree = useMemo(() => mode === 'tree' ? new Map(rows.map(row => [row.turn, headings(row.response)])) : undefined, [rows, mode])
  const visible = useMemo(() => rows.filter(row => {
    const mark = marks.get(row.turn)
    return (!stars || mark?.starred || exact !== undefined) && matchTurn(row, key, mark?.title)
  }).map(row => ({
    row, titles: tree?.get(row.turn) ?? [],
    promptAt: key ? row.prompt.toLowerCase().indexOf(key) : -1,
    answerAt: key ? row.response.toLowerCase().indexOf(key) : -1,
  })), [rows, key, tree, stars, marks, exact])
  useEffect(() => {
    if (!shown) return
    let frame = 0
    const update = () => {
      frame = 0
      const box = viewport(sessionId)
      if (box) setCurrent(reading(box)?.turn)
    }
    const scroll = (event: Event) => {
      if (!frame && event.target instanceof HTMLElement && event.target.hasAttribute('data-conversation-scroll')) frame = requestAnimationFrame(update)
    }
    update()
    document.addEventListener('scroll', scroll, true)
    return () => { cancelAnimationFrame(frame); document.removeEventListener('scroll', scroll, true) }
  }, [shown, sessionId, rows.length])
  useEffect(() => {
    if (!shown || !follow || key || !list.current) return
    const box = list.current, active = box.querySelector<HTMLElement>('[aria-current="location"]')
    if (!active) return
    const a = active.getBoundingClientRect(), b = box.getBoundingClientRect()
    if (a.top < b.top || a.bottom > b.bottom) box.scrollTop += a.top - b.top - b.height / 3
  }, [shown, current, follow, key, rows.length, mode, stars])
  useEffect(() => {
    if (!shown) setBusy(undefined)
    return () => job.current?.abort()
  }, [shown])
  const go = async (row: Turn, back?: Place, heading?: Heading) => {
    job.current?.abort()
    const abort = new AbortController()
    job.current = abort
    const box = viewport(sessionId)
    const from = box && reading(box)
    setBusy(row.turn); setError('')
    try {
      await locate(sessionId, row, load, abort.signal, back, heading)
      if (back) setStack(items => items.slice(0,-1))
      else if (from) setStack(items => [...items.slice(-19), from])
      setCurrent(row.turn)
    } catch (e) {
      if (!abort.signal.aborted) setError(e instanceof Error ? e.message : '定位失败，请重试')
    } finally { if (!abort.signal.aborted) setBusy(undefined) }
  }
  const previous = stack.at(-1)
  const prior = previous && rows.find(t => t.turn === previous.turn)
  const notice = error || (busy !== undefined ? `正在定位第 ${busy} 轮…` : loading ? '正在读取会话…' : status)
  return <section className="dtw-outline" data-mode={mode} aria-label="会话大纲">
    <header className="dtw-outline-tools"><select aria-label="大纲显示方式" value={mode} onChange={e => {
      void actions.update({type:'mode', sessionId, mode:outlineMode.parse(e.target.value)}).catch(actions.report)
    }}>
      <option value="questions">仅提问</option><option value="preview">问答预览</option><option value="tree">多级目录</option>
    </select>
      <button type="button" disabled={!prior} onClick={() => prior && void go(prior, previous)} title="回到跳转前的阅读位置">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4 3 10l6 6M3 10h12a6 6 0 0 1 6 6v3"/></svg>返回
      </button>
      <button type="button" title="刷新大纲" aria-label="刷新大纲" disabled={loading} onClick={() => { setError(''); setLoading(true); refresh(n => n + 1) }}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 4v6h-6M20.5 10a8.5 8.5 0 1 0-.7 6"/></svg>
      </button>
    </header>
    <label className="dtw-outline-search">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/></svg>
      <input type="search" aria-label="搜索当前会话" placeholder="搜索标题、问答或 #轮次" value={query} onChange={e => { setQuery(e.target.value); setFoldedHits(new Set()); if (list.current) list.current.scrollTop = 0 }}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && exact !== undefined && visible[0]) { e.preventDefault(); void go(visible[0].row) } }} />
      {exact !== undefined && <button type="button" disabled={!visible.length} onClick={() => void go(visible[0].row)}>跳转</button>}
    </label>
    <div className="dtw-outline-meta"><span>{key || stars ? `${visible.length} / ` : ''}{rows.length} 轮</span>
      <button type="button" disabled={exact !== undefined} aria-pressed={stars && exact === undefined} title="只看收藏" onClick={() => { setStars(!stars); if (list.current) list.current.scrollTop = 0 }}>★ 收藏 {count}</button>
      <label><input type="checkbox" checked={follow} onChange={e => setFollow(e.target.checked)} />跟随阅读</label></div>
    {notice && <small role="status">{notice}</small>}
    <div className="dtw-outline-list" ref={list}>
      {!visible.length && !loading && <p>{exact !== undefined ? '当前会话没有这一轮' : key ? '未找到匹配的问答' : stars ? '点击提问旁的星号收藏本轮' : '暂无对话轮次'}</p>}
      {visible.map(({row, titles, promptAt, answerAt}) => {
        const mark = marks.get(row.turn), title = mark?.title
        const star = mark?.starred ? '取消收藏' : '收藏'
        const open = key ? !foldedHits.has(row.turn) : opened.has(row.turn)
        const excerpt = (text: string, at: number) => {
          if (at < 0) return text.slice(0, 180)
          const start = Math.max(0, at - 8)
          return <>{start > 0 && '…'}{text.slice(start,at)}<mark>{text.slice(at,at+key.length)}</mark>{text.slice(at+key.length,at+key.length+120)}</>
        }
        return <div key={row.turn} className="dtw-outline-row">
          <div className="dtw-outline-line" onContextMenu={e => { e.preventDefault(); e.stopPropagation(); void actions.menu(sessionId, row.turn, e.clientX, e.clientY) }}>
            <button type="button" className="dtw-outline-question" aria-current={row.turn === current ? 'location' : undefined} title={`${row.prompt}\n\n${row.response.slice(0,240)}`} onClick={() => void go(row)}>
              <span>{mode === 'preview' ? `#${row.turn}` : String(row.turn).padStart(2,'0')}</span><strong>{title ? excerpt(title, key ? title.toLowerCase().indexOf(key) : -1) : row.prompt ? excerpt(row.prompt, promptAt) : `第 ${row.turn} 轮`}</strong>
              {title && promptAt >= 0 && <small>{excerpt(row.prompt, promptAt)}</small>}
              {(mode === 'preview' || answerAt >= 0) && row.response && <small>{answerAt >= 0 ? excerpt(row.response, answerAt) : answers?.get(row.turn)}</small>}
            </button>
            <button type="button" className="dtw-outline-star" aria-pressed={!!mark?.starred} title={star} aria-label={`${star}第 ${row.turn} 轮`}
              onClick={() => void actions.update({type:'star', sessionId, turn:row.turn, starred:!mark?.starred}).catch(actions.report)}>{mark?.starred ? '★' : '☆'}</button>
            <button type="button" className="dtw-outline-more" aria-label={`第 ${row.turn} 轮操作`} title="修改标题、复制或保存到随记" onClick={e => {
              const rect = e.currentTarget.getBoundingClientRect()
              void actions.menu(sessionId, row.turn, rect.left, rect.bottom)
            }}>⋯</button>
            {titles.length > 0 && <button type="button" className="dtw-outline-expand" aria-expanded={open} aria-label={`${open ? '收起' : '展开'}第 ${row.turn} 轮标题`} onClick={() => {
              const next = new Set(key ? foldedHits : opened)
              if (next.has(row.turn)) next.delete(row.turn); else next.add(row.turn)
              if (key) setFoldedHits(next); else setOpened(next)
            }}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg></button>}
          </div>
          {open && titles.length > 0 && <div className="dtw-outline-children">
            {titles.map(title => <button type="button" className="dtw-outline-heading" key={title.index} style={{paddingInlineStart: 12 + (title.level - 1) * 10}} onClick={() => void go(row, undefined, title)}>{title.title}</button>)}
          </div>}
        </div>
      })}
    </div>
  </section>
}

interface Sidebar {
  active(): { kind: string } | undefined
  isExpanded(): boolean
  toggleExpanded(): void
  openTab(kind: string): void
  openTabs?: { getSnapshot(): readonly { sessionId: string; kind: string; tabId: string }[] }
  focus(tabId: string): void
}

/** 每次用原生看板的当前状态判断，切换标签或手动收起后仍然有效。 */
export function toggleOutline(sidebar: Sidebar, sessionId: string) {
  const expanded = sidebar.isExpanded()
  if (expanded && sidebar.active()?.kind === kind) return sidebar.toggleExpanded()
  const existing = sidebar.openTabs?.getSnapshot().find(tab => tab.sessionId === sessionId && tab.kind === kind)
  if (!existing) return sidebar.openTab(kind)
  if (!expanded) sidebar.toggleExpanded()
  sidebar.focus(existing.tabId)
}

function OutlineIcon({size = 15}: {size?: number}) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11"/></svg>
}

export function registerOutline(ctx: any, actions: TurnActions) {
  const slots = ctx.get('slots'), tabs = ctx.get('sidebarRightTabs'), sidebar: Sidebar = ctx.get('sidebarRight')
  const Body = ({ sessionId, useProjection, useTabInfo }: {
    sessionId: string
    useProjection(key: string): Turn[] | undefined
    useTabInfo(): { tab: { visible: boolean } }
  }) => {
    const { tab } = useTabInfo()
    const data = useProjection('turnOutline')
    return <Outline key={sessionId} actions={actions} sessionId={sessionId} shown={tab.visible} previews={Array.isArray(data) ? data : empty}
      load={async seq => {
        const session = ctx.get('sessions').binding(sessionId)?.session
        if (!session?.loadThrough) throw new Error('当前会话不支持历史加载')
        await session.loadThrough(seq)
      }} fetchRows={async signal => {
        const reply = await ctx.get('connection').rpc.call('/api', `${RPC_NAMESPACE}/outline`, { args: { request: { sessionId } } }, AbortSignal.any([signal, AbortSignal.timeout(20000)]))
        if (!reply?.ok || !reply.value?.ok) throw new Error('读取失败')
        return reply.value.value
      }} />
  }
  const Entry = ({sessionId}: {sessionId: string}) => {
    const [failed, setFailed] = useState(false)
    return <button type="button" className="dtw-header-entry" title={failed ? '右侧看板暂不可用，点击重试' : '打开或收起会话大纲'} aria-label="会话大纲" onClick={() => {
      try { toggleOutline(sidebar, sessionId); setFailed(false) }
      catch { setFailed(true) }
    }}><OutlineIcon/><span>{failed ? '重试大纲' : '大纲'}</span></button>
  }
  const dispose: Array<() => void> = []
  try {
    const title = () => '会话大纲'
    dispose.push(tabs.register({ id: tabId, kind, title, guide: [{ id: tabId, title, order: 35, icon: OutlineIcon, description: () => '搜索问答，跳转到提问或回答标题' }] }))
    dispose.push(slots.inject(seat, () => slots.register({name: seat, key: tabId}, Body)))
    dispose.push(slots.inject(HEADER_SLOT, () => slots.register({name: HEADER_SLOT, id: kind, order: 12}, Entry)))
  } catch (error) { for (const stop of dispose.reverse()) stop(); throw error }
  return () => { for (const stop of dispose.reverse()) stop() }
}
