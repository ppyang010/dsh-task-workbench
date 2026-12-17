import { useId, useMemo, useState } from 'react'
import { Dialog } from './Dialog.tsx'
import { formatUpdatedAt, groupWorkspaces, matchesRow, type BoardRow } from './board-helpers.ts'

const completedAt = (row: BoardRow) => row.entry.stageCompletedAt ?? row.entry.updatedAt

export function CompletedDrawer({ rows, disabled, busy, openingId, error, onClose, onOpen, onResume, undoTitle }: {
  undoTitle?(id: string): (() => void) | undefined
  rows: BoardRow[]
  disabled: boolean
  busy: boolean
  openingId: string | null
  error?: string
  onClose(): void
  onOpen(id: string): void
  onResume(id: string): void
}) {
  const [query, setQuery] = useState('')
  const searchId = useId()
  const groups = useMemo(() => groupWorkspaces(rows.filter(row => matchesRow(row, query))
    .sort((a, b) => completedAt(b) - completedAt(a) || a.entry.sessionId.localeCompare(b.entry.sessionId))), [rows, query])
  return <Dialog title="阶段完成" description="回顾已收尾的阶段，或把会话移回我的关注继续推进。" busy={busy || !!openingId} onClose={onClose} drawer>
    <div className="dtw-completed-body">
      <label className="dtw-field" htmlFor={searchId}>搜索标题或备注</label>
      <input id={searchId} data-dtw-initial-focus type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索标题或备注" />
      {error && <p role="alert" className="dtw-idea-error">{error}</p>}
      {!groups.length && <p role="status">{query.trim() ? '没有匹配的会话。' : '暂无阶段完成的会话。可从卡片的「移动」菜单移入。'}</p>}
      {groups.map(group => <section key={group.key} className="dtw-completed-group">
        <h3>{group.title} <span>{group.rows.length}</span></h3>
        {group.rows.map(({ entry, title, unavailableReason }) => <article key={entry.sessionId} className="dtw-completed-card" data-dtw-session={entry.sessionId} tabIndex={-1}>
          <strong>{title}</strong>
          <p className="dtw-option-meta">移入于 {formatUpdatedAt(entry.stageCompletedAt ?? entry.updatedAt)}</p>
          {entry.note && <p className="dtw-completed-note">{entry.note}</p>}
          {unavailableReason && <p className="dtw-option-meta">{unavailableReason}</p>}
          <div className="dtw-completed-actions">
            {undoTitle?.(entry.sessionId) && <button type="button" className="dtw-button dtw-button-small" disabled={disabled || !!unavailableReason} onClick={undoTitle(entry.sessionId)}>撤销智能重命名</button>}
            <button type="button" className="dtw-button dtw-button-small" disabled={disabled || !!unavailableReason || !!openingId} onClick={() => onOpen(entry.sessionId)}>{openingId === entry.sessionId ? '正在打开…' : '打开原会话'}</button>
            <button type="button" className="dtw-button dtw-button-small" disabled={disabled || !!openingId} onClick={() => onResume(entry.sessionId)}>移回我的关注</button>
          </div>
        </article>)}
      </section>)}
    </div>
  </Dialog>
}
