import { TypeFilter } from './TitleType.tsx'
import { archiveFeedback } from './archive-feedback.ts'
import { splitTitle } from '../../shared/session-number.ts'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { STATUS_LABELS, type ArchiveBatchResult, type Command } from '../../shared/model.ts'
import type { SummaryTarget } from '../../shared/summary-tasks.ts'
import { activityTime, formatUpdatedAt, matchesRow, type BoardRow } from './board-helpers.ts'
import { Dialog } from './Dialog.tsx'
import { Icon } from './Icons.tsx'
import { StatusBadge } from './SessionCard.tsx'
import { ReferenceButton } from '../reference-draft.tsx'
import { sessionCopyText, writeSessionClipboard } from '../session-copy.tsx'

function RowCopy({ row }: { row: BoardRow }) {
  const [feedback, setFeedback] = useState('')
  const attempt = useRef(0)
  useEffect(() => {
    if (!feedback) return
    const timer = setTimeout(() => setFeedback(''), 2200)
    return () => clearTimeout(timer)
  }, [feedback])
  const copy = async (withName: boolean) => {
    const request = ++attempt.current
    const id = row.entry.sessionId
    const text = withName ? sessionCopyText(id, row.session?.title, row.session?.number) : id
    setFeedback('')
    const ok = await writeSessionClipboard(text)
    if (request === attempt.current) setFeedback(!ok ? '复制失败，请重试' : text === id ? '已复制 ID' : '已复制名称和 ID')
  }
  return <>
    <span role="status" className="dtw-option-meta">{feedback}</span>
    <button type="button" className="dtw-text-button" onClick={() => void copy(false)}><Icon name="copy" />复制 ID</button>
    <button type="button" className="dtw-text-button" onClick={() => void copy(true)}><Icon name="copy" />复制名称和 ID</button>
  </>
}

type Sort = 'recent' | 'old' | 'title' | 'manual'
const labels = { later: '暂时搁置', completed: '阶段完成', unfollow: '取消关注', archive: '归档', idea: '存为随记并归档' }
type Action = keyof typeof labels
const details = {
  later: '移到暂时搁置，保留关注和备注。', completed: '移到阶段完成，保留原对话和备注。',
  unfollow: '仅取消关注，可从「已取消关注」恢复。不会归档或删除会话。',
  archive: '逐条归档，成功后自动取消关注。不会强制停止正在运行的会话。',
  idea: '已开启自动完成。提交后默认模型将生成摘要，保存随记成功后自动归档原对话。',
}
export function workspaceList(rows: BoardRow[], query: string, status: string, sort: Sort) {
  return rows.filter(row => matchesRow(row, query, '', status)).sort((a, b) => {
    const pin = Number(!!b.entry.pinned) - Number(!!a.entry.pinned)
    if (pin || sort === 'manual') return pin
    if (sort === 'title') return a.title.localeCompare(b.title, 'zh-CN', { numeric: true })
    return (sort === 'recent' ? 1 : -1) * (activityTime(b) - activityTime(a))
  })
}

export function WorkspaceFocus({ name, rows, revision, disabled, busy, error, close, open, command, pin, archive, summary }: {
  name: string; rows: BoardRow[]; revision: number; disabled: boolean; busy: boolean; error?: string
  close(): void; open(id: string): void; command(value: Command): Promise<boolean>; pin(row: BoardRow): void
  archive?: (ids: string[]) => Promise<ArchiveBatchResult>
  summary?: { auto: boolean; start(target: SummaryTarget): void; render(target: SummaryTarget, back: () => void): ReactNode }
}) {
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [sort, setSort] = useState<Sort>('recent')
  const [ids, setIds] = useState(new Set<string>())
  const [menu, setMenu] = useState<string>()
  const [batch, setBatch] = useState(false)
  const [review, setReview] = useState<{ action: Action; targets: BoardRow[]; revision: number }>()
  const [draft, setDraft] = useState<SummaryTarget>()
  const [working, setWorking] = useState(false)
  const [message, setMessage] = useState('')
  const [result, setResult] = useState<ArchiveBatchResult>()
  const scroll = useRef(0)
  const viewport = useRef<HTMLDivElement>(null)
  const locked = useRef(false)
  const [category, setCategory] = useState('')
  const list = workspaceList(rows, query, status, sort).filter(row => !category || (splitTitle(row.title).type ?? '未分类') === category)
  const selected = list.filter(row => ids.has(row.entry.sessionId))
  const all = !!list.length && list.length === selected.length
  const blocked = disabled || working
  const reset = () => { setMenu(undefined); setBatch(false); setMessage(''); setIds(new Set()); if (viewport.current) viewport.current.scrollTop = 0 }
  const remember = () => { scroll.current = viewport.current?.scrollTop ?? 0 }
  useEffect(() => {
    if (!review && !result && !draft && viewport.current) viewport.current.scrollTop = scroll.current
  }, [review, result, draft])
  const start = (row: BoardRow) => {
    if (!summary) return
    const target = { sessionId: row.entry.sessionId, title: row.title.slice(0, 300) }
    setDraft(target); summary.start(target)
  }
  const request = (action: Action, targets: BoardRow[]) => {
    if (blocked || !targets.length) return
    remember(); setMenu(undefined); setBatch(false); setMessage('')
    if (action === 'idea' && summary && !summary.auto) start(targets[0])
    else setReview({ action, targets, revision })
  }
  const current = new Map(rows.map(row => [row.entry.sessionId, row]))
  const stale = review && (revision !== review.revision || review.targets.some(before => {
    const row = current.get(before.entry.sessionId)
    return !row || row.title !== before.title || row.status !== before.status || activityTime(row) !== activityTime(before) || row.unavailableReason !== before.unavailableReason
  }))
  const confirm = async () => {
    if (!review || stale || blocked || locked.current) return
    const { action, targets } = review
    const sessionIds = targets.map(row => row.entry.sessionId)
    locked.current = true; setWorking(true); setMessage('')
    try {
      if (action === 'idea') start(targets[0])
      else if (action === 'archive') {
        if (!archive) return
        const { result: next, notice } = archiveFeedback(targets.map(row => ({id:row.entry.sessionId, title:row.title})), await archive(sessionIds))
        if (notice) setMessage(notice)
        else setResult(next)
        setIds(new Set(next.items.filter(item => !item.ok).map(item => item.sessionId)))
      } else {
        const ok = await command(action === 'unfollow' ? { type: 'unfollowMany', sessionIds } : { type: 'organize', action, sessionIds, expectedRevision: review.revision })
        if (!ok) return
        setIds(new Set()); setMessage(`已处理 ${sessionIds.length} 条 · ${labels[action]}`)
      }
      setReview(undefined)
    } catch { setMessage('操作未能确认，请核对会话状态。') }
    finally { locked.current = false; setWorking(false) }
  }
  if (draft && summary) return summary.render(draft, () => setDraft(undefined))
  if (result) return <Dialog title="归档结果" description={`成功 ${result.items.filter(item => item.ok).length} 条，失败 ${result.items.filter(item => !item.ok).length} 条。`} busy={false} onClose={() => setResult(undefined)}>
    <div className="dtw-bulk-preview">{result.items.map(item => <p key={item.sessionId}>{item.title} · {item.message}</p>)}{result.syncWarning && <p role="alert">{result.syncWarning}</p>}</div>
    <footer className="dtw-dialog-footer"><button className="dtw-button" onClick={() => setResult(undefined)}>返回列表</button></footer>
  </Dialog>
  if (review) return <Dialog title={labels[review.action]} description={details[review.action]} busy={working || busy} onClose={() => setReview(undefined)}>
    <div className="dtw-bulk-preview"><ul>{review.targets.map(row => <li key={row.entry.sessionId}>{row.title} · {formatUpdatedAt(row.session?.updatedAt ?? 0)}</li>)}</ul>
      {(error || message || (stale && !working)) && <p role="alert">{error || message || '会话状态有变化，请返回重新核对。'}</p>}
    </div>
    <footer className="dtw-dialog-footer"><button className="dtw-button" disabled={working || busy} onClick={() => setReview(undefined)}>返回</button>
      <button className="dtw-button dtw-button-primary" disabled={blocked || stale} onClick={() => void confirm()}>确认{labels[review.action]} {review.targets.length} 条</button></footer>
  </Dialog>
  const toggle = (id: string) => { const next = new Set(ids); if (next.has(id)) next.delete(id); else next.add(id); setIds(next); setMenu(undefined) }
  return <Dialog title={`${name} 全部关注会话`} heading={<><Icon name="folder" /><span title={name}>{name}</span><em>/</em>全部关注会话<small>{list.length === rows.length ? rows.length : `${list.length} / ${rows.length}`}</small></>}
    description="当前工作区我的关注列表，置顶优先。切换筛选会清空选择。" busy={busy || working} onClose={close} className="dtw-workspace-dialog">
    <div className="dtw-dialog-tools">
      <TypeFilter value={category} change={value => { reset(); setCategory(value) }} />
      <div className="dtw-search"><Icon name="search" /><input data-dtw-initial-focus type="search" aria-label="搜索工作区关注会话" placeholder="搜索会话标题、备注或会话 ID" value={query} onChange={e => { reset(); setQuery(e.target.value) }} /></div>
      <select aria-label="筛选运行状态" value={status} onChange={e => { reset(); setStatus(e.target.value) }}><option value="">全部状态</option>{Object.entries(STATUS_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
      <select aria-label="会话排序" value={sort} onChange={e => { setMenu(undefined); setSort(e.target.value as Sort); if (viewport.current) viewport.current.scrollTop = 0 }}>
        <option value="recent">最近活跃优先</option><option value="old">最早活跃优先</option><option value="title">按标题排序</option><option value="manual">手动顺序</option>
      </select>
    </div>
    {(error || message) && <div className="dtw-dialog-note" role="status">{error || message}</div>}
    <div className="dtw-session-options dtw-workspace-list" ref={viewport}>
      <div className="dtw-ws-row dtw-ws-head"><input type="checkbox" aria-label="全选当前结果" checked={all} ref={el => { if (el) el.indeterminate = !all && !!selected.length }} disabled={!list.length || blocked} onChange={() => setIds(new Set(all || selected.length === 500 ? [] : list.slice(0, 500).map(row => row.entry.sessionId)))} />
        <span>会话标题</span><span>运行状态</span><button type="button" onClick={() => setSort(sort === 'recent' ? 'old' : 'recent')}>更新时间 {sort === 'recent' ? '↓' : sort === 'old' ? '↑' : ''}</button><span>操作</span>
      </div>
      {!list.length && <div className="dtw-empty">{rows.length ? '没有匹配的会话' : '此工作区暂无关注会话'}</div>}
      {list.map(row => {
        const id = row.entry.sessionId, checked = ids.has(id), time = row.session?.updatedAt ?? 0
        return <div key={id} className="dtw-ws-item" data-selected={checked}>
          <div className="dtw-ws-row">
            <input type="checkbox" aria-label={`选择：${row.title}`} disabled={blocked || (!checked && selected.length >= 500)} checked={checked} onChange={() => toggle(id)} />
            <div className="dtw-ws-name"><button type="button" className="dtw-ws-title" disabled={blocked || !!row.unavailableReason} title={row.unavailableReason || [row.title,row.entry.note].filter(Boolean).join('\n')} onClick={() => open(id)}>{row.entry.pinned && <span className="dtw-pin-label">置顶</span>}<span>{row.title}</span></button></div>
            <StatusBadge status={row.status} waitingLabel={row.session?.waitingLabel} />
            <time title={time ? new Date(time).toLocaleString('zh-CN') : undefined}>{formatUpdatedAt(time)}</time>
            <div className="dtw-ws-actions"><button type="button" className="dtw-text-button" disabled={blocked || !!row.unavailableReason} title={row.unavailableReason || row.title} onClick={() => open(id)}>打开对话</button>
              <button type="button" className="dtw-icon-button" aria-label={`更多操作：${row.title}`} aria-expanded={menu === id} onClick={() => { setBatch(false); setMenu(menu === id ? undefined : id) }}><Icon name="more" /></button>
            </div>
          </div>
          {menu === id && <div className="dtw-ws-options">
            <RowCopy row={row} />
            <ReferenceButton inline id={id} title={row.title} disabled={blocked || !!row.unavailableReason} />
            <button className="dtw-text-button" disabled={blocked} onClick={() => { setMenu(undefined); pin(row) }}>{row.entry.pinned ? '取消置顶' : '置顶'}</button>
            <button className="dtw-text-button" disabled={blocked} onClick={() => request('unfollow', [row])}>取消关注</button>
            {summary && <button className="dtw-text-button" disabled={blocked || !!row.unavailableReason} onClick={() => request('idea', [row])}>存为随记并归档</button>}
            <button className="dtw-text-button" disabled={blocked || !archive || !!row.unavailableReason} onClick={() => request('archive', [row])}>归档</button>
          </div>}
        </div>
      })}
    </div>
    {batch && !!selected.length && <div className="dtw-ws-options">
      {selected.some(row => row.entry.pinned) && <span>移入其他分类前请先取消置顶</span>}
      {(['later','completed','archive'] as const).map(action => <button key={action} className="dtw-button dtw-button-small" disabled={blocked || (action === 'archive' ? !archive || selected.some(row => !!row.unavailableReason) : selected.some(row => row.entry.pinned))} onClick={() => request(action, selected)}>{labels[action]}</button>)}
    </div>}
    <footer className="dtw-dialog-footer"><span className="dtw-selection-summary">已选 {selected.length} 条{list.length > 500 && '（最多 500 条）'} {selected.length > 0 && <button type="button" className="dtw-text-button" onClick={reset}>清空选择</button>}</span>
      <button className="dtw-button" disabled={blocked || !selected.length} onClick={() => request('unfollow', selected)}>取消关注</button>
      <button className="dtw-button" aria-expanded={batch && !!selected.length} disabled={blocked || !selected.length} onClick={() => { setMenu(undefined); setBatch(!batch) }}>批量整理</button>
      <button className="dtw-button dtw-button-primary" disabled={busy} onClick={close}>关闭</button>
    </footer>
  </Dialog>
}
