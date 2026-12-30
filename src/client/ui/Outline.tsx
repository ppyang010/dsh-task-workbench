import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { TurnActions } from '../turn-actions.ts'
import { RPC_NAMESPACE } from '../../shared/model.ts'
import { answerPreview, exactTurn, headings, matchTurn, mergeTurns, outlineMode, type Heading, type Turn } from '../../shared/outline.ts'
import { locate, reading, readingAtFrame, viewport, type Place } from '../outline-navigation.ts'
import { HEADER_SLOT } from '../header-entry.tsx'
import { groupsFor, createArtifactIndex, artifactTarget, artifactType, turnClock, type GroupMode } from '../../shared/outline-groups.ts'
import { artifactAddress, artifactDirectory, sessionPath } from '../artifact-preview.ts'
import { ArtifactImage, ArtifactList, type CopyArtifact } from './ArtifactList.tsx'
import { writeSessionClipboard } from '../session-copy.tsx'

const kind = 'dtw-outline'
const tabId = 'ppyang010-task-workbench-outline'
const seat = 'sidebar.right.pane.tab'
const empty: Turn[] = []
interface Props {
  actions: TurnActions
  sessionId: string
  shown: boolean
  previews: Turn[]
  preview(path:string):Promise<void>
  copy: CopyArtifact
  load(seq: number): Promise<unknown>
  fetchRows(signal: AbortSignal): Promise<{ rows: Turn[]; partial: boolean }>
}

function Outline({ sessionId, shown, previews, load, fetchRows, actions, preview, copy }: Props) {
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
  const [future, setFuture] = useState<Place[]>([])
  const [recent, setRecent] = useState<number[]>([])
  const [historyOpen, setHistoryOpen] = useState(false)
  const [grouping, setGrouping] = useState<GroupMode>('all')
  const [collapsed, setCollapsed] = useState(new Set<string>())
  const [openDates, setOpenDates] = useState<Set<string>>()
  const [today, setToday] = useState(()=>new Date())
  const picker = useRef<HTMLDivElement>(null)
  const jumpTarget = useRef<number>()
  const manualFold = useRef(false)
  useEffect(()=>{
    if (!shown || grouping!=='date') return
    const now = new Date()
    if (today.toDateString()!==now.toDateString()) { setToday(now); return }
    const midnight = new Date(now.getFullYear(),now.getMonth(),now.getDate()+1)
    const timer = setTimeout(()=>setToday(new Date()),midnight.getTime()-now.getTime()+100)
    return ()=>clearTimeout(timer)
  },[shown,grouping,today])
  const [selection, setSelection] = useState<Set<number>>()
  const [exporting, setExporting] = useState(false)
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
  const groups = useMemo(()=>groupsFor(rows,marks,grouping,today),[rows,marks,grouping,today])
  const clocks = useMemo(()=>mode==='preview' && grouping!=='files' ? new Map(rows.map(r=>[r.turn,turnClock(r.time)])) : undefined,[rows,mode,grouping])
  const indexFiles = useMemo(createArtifactIndex,[])
  const notify = useMemo(()=>actions.message.bind(actions),[actions])
  const files = useMemo(()=>grouping==='files' ? indexFiles(rows) : undefined,[rows,grouping,indexFiles])
  const count = useMemo(() => rows.filter(row => marks.get(row.turn)?.starred).length, [rows, marks])
  const tree = useMemo(() => mode === 'tree' ? new Map(rows.map(row => [row.turn, headings(row.response)])) : undefined, [rows, mode])
  const visible = useMemo(() => rows.filter(row => {
    const mark = marks.get(row.turn)
    if (files && !files.has(row.turn)) return false
    if (exact !== undefined) return row.turn===exact
    if (stars && !mark?.starred) return false
    const items = files?.get(row.turn)
    return matchTurn(row,key,mark?.title) || [mark?.note,mark?.chapter].some(v=>v?.toLowerCase().includes(key)) ||
      items?.some(file=>`${file.path} ${file.description ?? ''} ${artifactType(file.path)}`.toLowerCase().includes(key))
  }).map(row => ({
    row, titles: tree?.get(row.turn) ?? [],
    promptAt: key ? row.prompt.toLowerCase().indexOf(key) : -1,
    answerAt: key ? row.response.toLowerCase().indexOf(key) : -1,
  })), [rows, key, tree, stars, marks, exact, files])
  const fileCount = useMemo(()=>files ? visible.reduce((n,item)=>n+(files.get(item.row.turn)?.length ?? 0),0) : 0,[files,visible])
  const fileTurn = shown && files && follow && !key ? artifactTarget(visible,current) : undefined
  // 只滚动产物列表。同一段无产物的对话共用一个目标，避免打断手动浏览。
  useLayoutEffect(()=>{
    const box=list.current
    if (!box || fileTurn===undefined) return
    const target=box.querySelector<HTMLElement>(`[data-outline-turn="${fileTurn}"]`)
    if (!target) return
    const a=target.getBoundingClientRect(), b=box.getBoundingClientRect()
    if (a.top<b.top || a.bottom>b.bottom) {
      box.scrollTop+=a.top-b.top-Math.max(0,Math.min(b.height/3,b.height-a.height-8))
    }
  },[fileTurn,stars,mode,visible.length,fileCount])
  const sections = useMemo(()=>{
    const result = new Map<string,typeof visible>()
    for (const item of visible) {
      const id = groups.get(item.row.turn)?.id ?? 'all'
      if (!result.has(id)) result.set(id,[])
      result.get(id)!.push(item)
    }
    return [...result].map(([id,items])=>({id,items,group:groups.get(items[0].row.turn)}))
  },[visible,groups])
  const activeDate = grouping==='date' && current ? groups.get(current)?.id : undefined
  const defaultDate = sections.find(s=>s.id===activeDate)?.id ?? sections.at(-1)?.id
  const expanded = openDates ?? new Set(defaultDate ? [defaultDate] : [])
  useEffect(()=>{
    if (!follow && grouping==='date' && defaultDate && !loading && !openDates) setOpenDates(new Set([defaultDate]))
  },[follow,grouping,defaultDate,loading,openDates])
  useEffect(()=>{
    if (!shown || !follow || !activeDate) return
    setOpenDates(old=>old && !old.has(activeDate) ? new Set(old).add(activeDate) : old)
  },[activeDate,follow,shown])
  const batch = async (destination:'idea'|'download'|'copy') => {
    if (!selection?.size || exporting) return
    setExporting(true);setError('')
    try {
      await actions.batch(sessionId,[...selection].sort((a,b)=>a-b),destination)
      if (destination==='idea') setSelection(undefined)
    } catch (err) { setError(err instanceof Error ? err.message : '批量操作失败') }
    finally {setExporting(false)}
  }
  useEffect(() => {
    if (!shown) return
    let frame = 0
    const update = (stamp?:number) => {
      frame = 0
      const box = viewport(sessionId)
      if (box) setCurrent((stamp===undefined ? reading(box) : readingAtFrame(box,stamp))?.turn)
    }
    const scroll = (event: Event) => {
      if (!frame && event.target instanceof HTMLElement && event.target.hasAttribute('data-conversation-scroll')) frame = requestAnimationFrame(update)
    }
    update()
    document.addEventListener('scroll', scroll, true)
    return () => { cancelAnimationFrame(frame); document.removeEventListener('scroll', scroll, true) }
  }, [shown, sessionId, rows.length])
  useEffect(() => {
    if (!shown || !list.current) return
    if (jumpTarget.current!==undefined) {
      const target = list.current.querySelector<HTMLElement>(`[data-outline-turn="${jumpTarget.current}"]`)
      if (target) {
        const header = target.closest('.dtw-section')?.querySelector('.dtw-group')
        list.current.scrollTop += target.getBoundingClientRect().top-list.current.getBoundingClientRect().top-(header?.getBoundingClientRect().height ?? 0)-6
        jumpTarget.current=undefined
      }
      return
    }
    if (manualFold.current) { manualFold.current=false; return }
    if (!follow || key || grouping==='files') return
    const box = list.current, active = box.querySelector<HTMLElement>('[aria-current="location"]')
    if (!active) return
    const a = active.getBoundingClientRect(), b = box.getBoundingClientRect()
    const header = active.closest('.dtw-section')?.querySelector('.dtw-group')
    if (a.top < b.top+(header?.getBoundingClientRect().height ?? 0) || a.bottom > b.bottom) box.scrollTop += a.top - b.top - b.height / 3
  }, [shown, current, follow, key, rows.length, mode, stars, grouping, activeDate, openDates])
  useEffect(() => {
    if (!shown) setBusy(undefined)
    return () => job.current?.abort()
  }, [shown])
  const go = async (row: Turn, back?: Place, heading?: Heading, forward=false, answer?:boolean) => {
    job.current?.abort()
    const abort = new AbortController()
    job.current = abort
    const box = viewport(sessionId)
    const from = box && reading(box)
    setBusy(row.turn); setError('')
    try {
      const inPrompt = row.prompt.toLowerCase().includes(key)
      const hit = key && exact===undefined && !back && !heading && (inPrompt || row.response.toLowerCase().includes(key)) ? {key,answer:answer ?? !inPrompt} : undefined
      const found = await locate(sessionId, row, load, abort.signal, back, heading, hit)
      if (!found) setError('原文格式有差异，已定位到所属轮次')
      if (back && !forward) {
        setStack(items=>items.slice(0,-1))
        if (from) setFuture(items=>[...items.slice(-19),from])
      } else {
        setFuture(items=>forward ? items.slice(0,-1) : [])
        if (from) setStack(items=>[...items.slice(-19),from])
      }
      setCurrent(row.turn)
      setRecent(items=>[...new Set([row.turn,...(from ? [from.turn] : []),...items])].slice(0,20))
    } catch (e) {
      if (!abort.signal.aborted) setError(e instanceof Error ? e.message : '定位失败，请重试')
    } finally { if (!abort.signal.aborted) setBusy(undefined) }
  }
  const previous = stack.at(-1)
  const prior = previous && rows.find(t => t.turn === previous.turn)
  const next = future.at(-1), nextRow = next && rows.find(t=>t.turn===next.turn)
  const notice = error || (busy !== undefined ? `正在定位第 ${busy} 轮…` : loading ? '正在读取会话…' : status)
  return <section className="dtw-outline" data-mode={mode} data-view={grouping} aria-label="会话大纲">
    <header className="dtw-outline-tools"><select aria-label="大纲显示方式" value={mode} onChange={e => {
      void actions.update({type:'mode', sessionId, mode:outlineMode.parse(e.target.value)}).catch(actions.report)
    }}>
      <option value="questions">仅提问</option><option value="preview">问答预览</option><option value="tree">多级目录</option>
    </select>
      <button type="button" aria-label="返回" disabled={!prior} onClick={() => prior && void go(prior, previous)} title="回到跳转前的阅读位置">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 5 3 12l7 7M3 12h18"/></svg>
      </button>
      <button type="button" aria-label="前进" title="前进" disabled={!nextRow} onClick={()=>nextRow && void go(nextRow,next,undefined,true)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 5 7 7-7 7M3 12h18"/></svg></button>
      <button type="button" title="最近跳转" aria-label="最近跳转" aria-expanded={historyOpen} disabled={!recent.length} onClick={()=>setHistoryOpen(!historyOpen)}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/></svg></button>
      <button type="button" title="刷新大纲" aria-label="刷新大纲" disabled={loading} onClick={() => { setError(''); setLoading(true); refresh(n => n + 1) }}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 4v6h-6M20.5 10a8.5 8.5 0 1 0-.7 6"/></svg>
      </button>
    </header>
    {historyOpen && <div className="dtw-history" aria-label="最近跳转列表">{recent.map(turn=>{
      const row=rows.find(r=>r.turn===turn)
      return row && <button key={turn} onClick={()=>{setHistoryOpen(false);void go(row)}}>#{turn}　{marks.get(turn)?.title || row.prompt.slice(0,70) || '查看本轮'}</button>
    })}</div>}
    <div className="dtw-views">
      {(['all','chapter','date','files'] as const).map((v,i)=><button type="button" key={v} aria-pressed={grouping===v} onClick={()=>{
        setGrouping(v)
        if (v==='date') setOpenDates(undefined)
        if (list.current && v!=='files') list.current.scrollTop=0
      }}>{['全部','章节','日期','产物'][i]}</button>)}
      <button type="button" disabled={exporting} onClick={()=>{setSelection(selection ? undefined : new Set());setError('')}}>{selection?'取消':'多选'}</button>
    </div>
    <label className="dtw-outline-search">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/></svg>
      <input type="search" aria-label="搜索当前会话" placeholder={files?'搜索文件名、类型、问答或 #轮次':'搜索标题、问答或 #轮次'} value={query} onChange={e => { setQuery(e.target.value); setFoldedHits(new Set()); if (list.current) list.current.scrollTop = 0 }}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && key && visible[0]) { e.preventDefault(); void go(visible[0].row) } }} />
      {exact !== undefined && <button type="button" disabled={!visible.length} onClick={() => void go(visible[0].row)}>跳转</button>}
    </label>
    <div className="dtw-outline-meta"><span>{files ? `${fileCount} 个文件 · ${visible.length} 轮` : `${key || stars ? `${visible.length} / ` : ''}${rows.length} 轮`}</span>
      <button type="button" disabled={exact !== undefined} aria-pressed={stars && exact === undefined} title="只看收藏" onClick={() => { setStars(!stars); if (list.current) list.current.scrollTop = 0 }}>★ 收藏 {count}</button>
      <label><input type="checkbox" checked={follow} onChange={e => {
        if (!e.target.checked && grouping==='date' && !openDates) setOpenDates(expanded)
        setFollow(e.target.checked)
      }} />跟随阅读</label></div>
    {selection && <fieldset className="dtw-batch" disabled={exporting}>
      <button type="button" onClick={()=>setSelection(new Set(visible.map(v=>v.row.turn)))}>全选结果</button>
      <button type="button" onClick={()=>setSelection(new Set())}>清空 ({selection.size})</button>
      <button type="button" disabled={!selection.size} onClick={()=>void batch('idea')}>合并到随记</button>
      <button type="button" disabled={!selection.size} onClick={()=>void batch('download')}>导出 MD</button>
      <button type="button" disabled={!selection.size} onClick={()=>void batch('copy')}>复制 MD</button>
    </fieldset>}
    {grouping==='date' && sections.length>0 && <div className="dtw-date-tools">
      <span>{sections.length} 天</span>
      <button disabled={!!key} onClick={()=>{manualFold.current=true;setOpenDates(new Set(sections.map(s=>s.id)))}}>全部展开</button>
      <button disabled={!!key} onClick={()=>{manualFold.current=true;setOpenDates(new Set())}}>全部折叠</button>
      <div className="dtw-turn-menu dtw-date-picker" ref={picker} aria-label="跳转到日期">
        {[...sections].reverse().map(({id,group,items})=><button key={id} aria-current={id===activeDate?'date':undefined} onClick={()=>{
          picker.current?.hidePopover()
          const first = items[0].row
          jumpTarget.current=first.turn
          setOpenDates(new Set(expanded).add(id))
          void go(first)
        }}>{group?.label} · {items.length} 轮</button>)}
      </div>
    </div>}
    {notice && <small role="status">{notice}</small>}
    <div className="dtw-outline-list" ref={list}>
      {grouping==='chapter' && ![...marks.values()].some(mark=>mark.chapter) && <p>在轮次「⋯」中选择「从这里新建章节」</p>}
      {!visible.length && !loading && <p>{files ? '没有匹配的产物' : exact !== undefined ? '当前会话没有这一轮' : key ? '未找到匹配的问答' : stars ? '点击提问旁的星号收藏本轮' : '暂无对话轮次'}</p>}
      {sections.map(({group,id,items})=>{
        const date = grouping==='date'
        const folded = !!group && !key && (date ? !expanded.has(id) : collapsed.has(id))
        const toggle = ()=>{
          if (date) {
            manualFold.current=true
            const copy = new Set(expanded); if (folded) copy.add(id); else copy.delete(id); setOpenDates(copy)
          } else {
            const copy = new Set(collapsed); if (folded) copy.delete(id); else copy.add(id); setCollapsed(copy)
          }
        }
        return <div className="dtw-section" key={id}>
          {group && <div className="dtw-group">
            <button type="button" aria-expanded={!folded} disabled={!!key} aria-label={`${folded?'展开':'折叠'}${group.label}`} onClick={toggle}>{folded?'▸':'▾'}{!date && ` ${group.label} · ${items.length} 轮`}</button>
            {date && <button type="button" className="dtw-date-label" title="跳转到日期" onClick={event=>{
              const menu=picker.current!, rect=event.currentTarget.getBoundingClientRect()
              menu.popover='auto'; menu.showPopover()
              menu.style.left=`${Math.max(4,Math.min(rect.left,innerWidth-menu.offsetWidth-6))}px`
              menu.style.top=`${Math.max(4,Math.min(rect.bottom,innerHeight-menu.offsetHeight-6))}px`
              menu.querySelector('button')?.focus({preventScroll:true})
            }}><span>{group.label}</span><span>{items.length} 轮 ▾</span></button>}
            {group.start && <button type="button" title="编辑章节" onClick={e=>void actions.menu(sessionId,group.start!,e.clientX,e.clientY)}>⋯</button>}
          </div>}
          {!folded && items.map(({row,titles,promptAt,answerAt})=>{
        const clock = clocks?.get(row.turn)
        const mark = marks.get(row.turn), title = mark?.title
        const star = mark?.starred ? '取消收藏' : '收藏'
        const open = key ? !foldedHits.has(row.turn) : opened.has(row.turn)
        const excerpt = (text: string, at: number) => {
          if (at < 0) return text.slice(0, 180)
          const start = Math.max(0, at - 8)
          return <>{start > 0 && '…'}{text.slice(start,at)}<mark>{text.slice(at,at+key.length)}</mark>{text.slice(at+key.length,at+key.length+120)}</>
        }
        return <div key={row.turn} className="dtw-outline-row" data-outline-turn={row.turn} style={files ? {containIntrinsicBlockSize:`auto ${68+39*files.get(row.turn)!.length}px`} : undefined}>
          <div className="dtw-outline-line" onContextMenu={e => { e.preventDefault(); e.stopPropagation(); void actions.menu(sessionId, row.turn, e.clientX, e.clientY) }}>
            {selection && <input type="checkbox" disabled={exporting} aria-label={`选择第 ${row.turn} 轮`} checked={selection.has(row.turn)} onChange={()=>{
              const copy=new Set(selection);if(copy.has(row.turn))copy.delete(row.turn);else copy.add(row.turn);setSelection(copy)
            }}/>}
            <button type="button" className="dtw-outline-question" aria-current={row.turn === current ? 'location' : undefined} title={`${row.prompt}\n\n${row.response.slice(0,240)}`} onClick={e => void go(row,undefined,undefined,false,answerAt>=0 && (e.target as Element).closest('[data-answer]') ? true : undefined)}>
              <span>{mode === 'preview' ? `#${row.turn}` : String(row.turn).padStart(2,'0')}</span><strong>{title ? excerpt(title, key ? title.toLowerCase().indexOf(key) : -1) : row.prompt ? excerpt(row.prompt, promptAt) : `第 ${row.turn} 轮`}</strong>
              {clock && <time title={clock.full}>{clock.short}</time>}
              {title && promptAt >= 0 && <small>{excerpt(row.prompt, promptAt)}</small>}
              {(mode === 'preview' || answerAt >= 0) && row.response && <small data-answer="">{answerAt >= 0 ? excerpt(row.response, answerAt) : answers?.get(row.turn)}</small>}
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
          {mark?.note && <button className="dtw-note" title={mark.note} onClick={e=>void actions.menu(sessionId,row.turn,e.clientX,e.clientY)}>备注 · {excerpt(mark.note,key ? mark.note.toLowerCase().indexOf(key) : -1)}</button>}
          {files && <ArtifactList files={files.get(row.turn)!} preview={preview} notify={notify} turn={row.turn} copy={copy}/>}
          {open && titles.length > 0 && <div className="dtw-outline-children">
            {titles.map(title => <button type="button" className="dtw-outline-heading" key={title.index} style={{paddingInlineStart: 12 + (title.level - 1) * 10}} onClick={() => void go(row, undefined, title)}>{title.title}</button>)}
          </div>}
        </div>
          })}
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
    const [image,setImage]=useState<string>()
    useEffect(()=>{setImage(undefined)},[sessionId,tab.visible])
    const preview = useMemo(()=>async (path:string)=>{
      const absolute=sessionPath(ctx,sessionId,path)
      if (artifactType(path)==='图片') {setImage(absolute);return}
      const pane=ctx.get('sidebarRight')
      if (!pane?.openResource) throw new Error('文件预览暂不可用，请复制路径查看')
      await pane.openResource(artifactAddress(sessionId,absolute))
    },[sessionId])
    const copy = useMemo<CopyArtifact>(()=>async (turn,path,mode)=>{
      if (mode !== 'file') {
        const absolute=sessionPath(ctx,sessionId,path)
        if (!await writeSessionClipboard(mode==='directory'?artifactDirectory(absolute):absolute)) throw new Error('路径复制失败')
        return mode==='directory'?'已复制所在目录':'已复制完整文件路径'
      }
      if (location.protocol!=='dsh-app:' && !['localhost','127.0.0.1','[::1]'].includes(location.hostname)) throw new Error('请在本机 DSH 桌面复制文件')
      const reply=await ctx.get('connection').rpc.call('/api',`${RPC_NAMESPACE}/copyArtifact`,{args:{request:{sessionId,turn,path}}},AbortSignal.timeout(20000))
      if (!reply?.ok || !reply.value?.ok || reply.value.value!==true) throw new Error(reply?.value?.error?.message || '复制文件失败，请重试')
      return '已复制文件，可粘贴到微信'
    },[sessionId])
    return <><Outline key={sessionId} actions={actions} sessionId={sessionId} shown={tab.visible} previews={Array.isArray(data) ? data : empty} copy={copy}
      preview={preview} load={async seq => {
        const session = ctx.get('sessions').binding(sessionId)?.session
        if (!session?.loadThrough) throw new Error('当前会话不支持历史加载')
        await session.loadThrough(seq)
      }} fetchRows={async signal => {
        const reply = await ctx.get('connection').rpc.call('/api', `${RPC_NAMESPACE}/outline`, { args: { request: { sessionId } } }, AbortSignal.any([signal, AbortSignal.timeout(20000)]))
        if (!reply?.ok || !reply.value?.ok) throw new Error('读取失败')
        return reply.value.value
      }} />
      {image && tab.visible && <ArtifactImage path={image} close={()=>setImage(undefined)}/>}
    </>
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
    // 工作台 11、大纲 13、侧边 14，避免同序时受加载顺序影响。
    dispose.push(slots.inject(HEADER_SLOT, () => slots.register({name: HEADER_SLOT, id: kind, order: 13}, Entry)))
  } catch (error) { for (const stop of dispose.reverse()) stop(); throw error }
  return () => { for (const stop of dispose.reverse()) stop() }
}
