import { useRef, useState, type ReactNode } from 'react'
import type { SummaryTarget } from '../../shared/summary-tasks.ts'
import { COLUMNS, type Command } from '../../shared/model.ts'
import { activityTime, formatUpdatedAt, reviewCandidates, type BoardRow, type ReviewScope } from './board-helpers.ts'
import { Dialog } from './Dialog.tsx'

const scopes = { '7': '7 天未活跃', '30': '30 天未活跃', completed: '阶段完成', idle: '全部空闲' }
const actions = { keep: '继续关注', focus: '移回我的关注', later: '暂时搁置', completed: '阶段完成', unfollow: '取消关注', archive: '归档' }
type Action = keyof typeof actions
const impact = {
  keep: '只在本次整理中跳过这些会话。关注和分类保持不变。',
  focus: '将这些会话从阶段完成移回我的关注，保留备注。',
  later: '将这些卡片移入暂时搁置，保留关注和备注。',
  completed: '将这些卡片移入阶段完成，保留原对话和备注。',
  unfollow: '只取消关注，原会话不会归档或删除。之后可在已取消关注中恢复。',
  archive: '将打开原生归档确认。归档成功后会取消关注，不会强制停止运行。',
}

export function OrganizeFocus({ rows, now, revision, disabled, busy, error, command, archive, summary, close }: {
  summary?: { auto: boolean; start(target: SummaryTarget): void; render(target: SummaryTarget, back: () => void): ReactNode; status(id: string): string | undefined }
  rows: BoardRow[]; now: number; revision: number; disabled: boolean; busy: boolean; error?: string
  command: (request: Command) => Promise<boolean>; archive?: (ids: string[]) => void; close: () => void
}) {
  const [scope, setScope] = useState<ReviewScope>('7')
  const [workspace, setWorkspace] = useState('')
  const [skipped, setSkipped] = useState(new Set<string>())
  const [queue, setQueue] = useState<BoardRow[]>()
  const [active, setActive] = useState<SummaryTarget>()
  const [ids, setIds] = useState(new Set<string>())
  const [review, setReview] = useState<{ action: Exclude<Action, 'archive'>; rows: BoardRow[]; revision: number }>()
  const [notice, setNotice] = useState('')
  const locked = useRef(false)
  const candidates = reviewCandidates(rows, scope, now).filter(row => !skipped.has(row.entry.sessionId))
  const workspaces = new Map(rows.filter(row => !row.mirrored && row.session?.workspaceId).map(row => [row.session!.workspaceId, row.workspaceTitle]))
  const list = candidates.filter(row => !workspace || row.session?.workspaceId === workspace)
  const selected = list.filter(row => ids.has(row.entry.sessionId))
  const reset = () => { setIds(new Set()); setReview(undefined); setNotice('') }
  const stale = review && (revision !== review.revision || selected.length !== review.rows.length || selected.some((row, index) => {
    const before = review.rows[index]
    return row.entry.sessionId !== before.entry.sessionId || activityTime(row) !== activityTime(before) || row.title !== before.title
  }))
  const confirm = async () => {
    if (disabled || !review || stale || locked.current) return
    locked.current = true
    try {
      const sessionIds = review.rows.map(row => row.entry.sessionId)
      if (review.action === 'keep') setSkipped(new Set([...skipped, ...sessionIds]))
      else if (!await command({ type: 'organize', expectedRevision: review.revision, sessionIds, action: review.action })) return
      reset(); setNotice(`${actions[review.action]} · 已处理 ${sessionIds.length} 条`)
    } finally { locked.current = false }
  }
  const openDraft = (row: BoardRow) => {
    if (!summary || disabled) return
    const target = { sessionId: row.entry.sessionId, title: row.title.slice(0, 300) }
    setActive(target)
    summary.start(target)
  }
  if (active && summary) return summary.render(active, () => setActive(undefined))
  if (queue && summary) {
    const latest = new Map(candidates.map(row => [row.entry.sessionId, row]))
    return <Dialog title="存为随记并归档" className="dtw-dialog-add" busy={busy} onClose={() => setQueue(undefined)}
      description={`每条会话生成一份独立随记。点击对应按钮后，DSH 默认模型会读取该会话的可见对话生成摘要。${summary.auto ? '已开启自动完成，提交后将自动保存随记并归档原会话。' : '可编辑草稿，确认保存成功后才归档。'}`}>
      <div className="dtw-session-options">{queue.map(row => {
        const id = row.entry.sessionId
        const current = latest.get(id)
        const changed = !current || current.title !== row.title || activityTime(current) !== activityTime(row) || current.entry.columnId !== row.entry.columnId
        const status = summary.status(id)
        return <div className="dtw-removed-item" key={id}>
          <div className="dtw-removed-main"><strong className="dtw-option-title">{row.title}</strong>
            <p className="dtw-option-meta">{row.workspaceTitle} · {status ?? (changed ? '会话状态已变化，请返回重新选择' : '待生成')}</p>
          </div>
          <button type="button" className="dtw-button dtw-button-small" disabled={disabled || (changed && !status)} onClick={() => openDraft(row)}>{status ? '查看任务' : summary.auto ? '生成并自动归档' : '生成草稿'}</button>
        </div>
      })}</div>
      <footer className="dtw-dialog-footer"><button type="button" className="dtw-button" disabled={busy} onClick={() => setQueue(undefined)}>返回整理</button></footer>
    </Dialog>
  }
  return <Dialog title="整理关注" className="dtw-dialog-add" busy={busy} onClose={close}
    description={review ? impact[review.action] : '按会话最后更新时间从早到晚排列。只列出空闲会话，跳过置顶、运行中、等待回应和完成未读。'}>
    {!review && <div className="dtw-dialog-tools dtw-review-tools">
      <select aria-label="整理范围" value={scope} onChange={e => { reset(); setScope(e.target.value as ReviewScope) }}>
        {Object.entries(scopes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
      <select aria-label="整理工作区" value={workspace} onChange={e => { reset(); setWorkspace(e.target.value) }}><option value="">全部工作区</option>
        {[...workspaces].map(([id, title]) => <option key={id} value={id}>{title}</option>)}
      </select>
      <button type="button" className="dtw-text-button" disabled={!list.length || busy} onClick={() => setIds(ids.size ? new Set() : new Set(list.slice(0, 500).map(row => row.entry.sessionId)))}>{ids.size ? '清空选择' : list.length > 500 ? '选择前 500 条' : `全选 ${list.length} 条`}</button>
    </div>}
    {error && <p className="dtw-dialog-error" role="alert">{error}</p>}
    {stale && !busy && <p className="dtw-dialog-error" role="alert">会话或看板有更新，请返回重新核对。</p>}
    {notice && <p className="dtw-dialog-note" role="status">{notice}</p>}
    <div className="dtw-session-options">
      {!review && !list.length && <div className="dtw-empty">当前范围没有待整理的会话</div>}
      {(review?.rows ?? list).map(row => {
        const id = row.entry.sessionId
        return <div className="dtw-session-option" key={id}><label className="dtw-option-select">
          {!review && <input type="checkbox" aria-label={`选择：${row.title}`} checked={ids.has(id)} disabled={busy || (!ids.has(id) && ids.size >= 500)} onChange={() => {
            const next = new Set(ids); if (next.has(id)) next.delete(id); else next.add(id); setIds(next)
          }} />}
          <span className="dtw-option-main"><span className="dtw-option-title">{row.title}</span>
            <span className="dtw-option-meta">{row.workspaceTitle} · {COLUMNS.find(c => c.id === row.entry.columnId)?.title} · {formatUpdatedAt(activityTime(row))}</span>
          </span><span className="dtw-option-meta">{Math.max(0, Math.floor((now - activityTime(row)) / 86_400_000))} 天未活跃</span>
        </label></div>
      })}
    </div>
    <footer className="dtw-dialog-footer dtw-review-footer">
      {review ? <><button type="button" className="dtw-button" disabled={busy} onClick={() => setReview(undefined)}>返回</button>
        <button type="button" className="dtw-button dtw-button-primary" disabled={disabled || stale} onClick={() => void confirm()}>确认{actions[review.action]} {review.rows.length} 条</button></> : <>
        <span className="dtw-selection-summary">已选 {selected.length} 条</span>
        {(scope === 'completed' ? ['focus', 'later', 'unfollow'] as const : ['keep', 'later', 'completed', 'unfollow'] as const).map(action =>
          <button type="button" className="dtw-button dtw-button-small" key={action} title={impact[action]} disabled={disabled || !selected.length}
            onClick={() => setReview({ action, rows: selected, revision })}>{actions[action]}</button>)}
        <div className="dtw-review-archive" role="group" aria-label="归档操作">
          {summary && <button type="button" className="dtw-button dtw-button-small" title="使用 DSH 默认模型生成随记，保存成功后再归档" disabled={disabled || !selected.length} onClick={() => {
            if (selected.length === 1 && !summary.auto) openDraft(selected[0])
            else setQueue(selected)
          }}>存为随记并归档</button>}
          <button type="button" className="dtw-button dtw-button-small" title={impact.archive} disabled={disabled || !selected.length || !archive}
            onClick={() => archive?.(selected.map(row => row.entry.sessionId))}>{actions.archive}</button>
        </div>
      </>}
    </footer>
  </Dialog>
}
