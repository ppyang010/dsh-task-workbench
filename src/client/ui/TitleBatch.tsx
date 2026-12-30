import { TitleType } from './TitleType.tsx'
import { numberedTitle } from '../../shared/session-number.ts'
import { useEffect, useRef, useState } from 'react'
import { defaultTitleOptions, type BoardControllerFace, type ClientState, type Command, type ModelSelection, type TitleOptions } from '../../shared/model.ts'
import { shortTitle } from '../../shared/title.ts'
import { Dialog } from './Dialog.tsx'
import { splitTitle } from '../../shared/session-number.ts'

export type Trigger = 'focus' | 'completed'
export function TitleSettings({ value = defaultTitleOptions, disabled, command }: { value?: TitleOptions; disabled: boolean; command(c: Command): Promise<boolean> }) {
  const change = (field: keyof TitleOptions, checked: boolean) => {
    const next = { ...value, [field]: checked }
    if (!next.focus && !next.completed) next.direct = false
    void command({ type: 'titleOptions', value: next })
  }
  return <section className="dtw-title-settings"><strong>AI 智能重命名</strong>
    <p>以下操作成功后，自动把可见问答发给 DSH 默认模型生成建议，长会话使用节选。每条可能消耗额度，敏感内容请使用手动改名。不会扫描旧会话。</p>
    <label><input type="checkbox" disabled={disabled} checked={value.focus} onChange={e => change('focus', e.target.checked)} />手动添加到「我的关注」时生成</label>
    <label><input type="checkbox" disabled={disabled} checked={value.completed} onChange={e => change('completed', e.target.checked)} />手动移入「阶段完成」时生成</label>
    <label><input type="checkbox" disabled={disabled || !(value.focus || value.completed)} checked={value.direct} onChange={e => change('direct', e.target.checked)} />直接应用到系统生成的标题</label>
    <p>默认只展示建议。直接应用会修改并固定 DSH 原生标题，手动命名或来源不明时仍需确认。可撤销最近一次修改。</p>
  </section>
}

export function titleBlocked(state: ClientState, id: string, trigger?: Trigger, recent = false) {
  const row = state.sessions.find(item => item.id === id)
  const entry = state.board.entries.find(item => item.sessionId === id)
  if (!state.connected || !state.runtimeReady) return '会话目录未连接'
  if ((!entry && !(recent && !trigger && state.recent?.visits.some(v => v.id === id))) || !row?.openable || row.missing || row.archived) return '已移除、已归档或不可用'
  if (entry?.source === 'sidechat' || row.sidechat || row.subagent) return '侧聊或子代理不可改名'
  if (trigger && (entry?.columnId !== trigger || !state.board.titleOptions?.[trigger])) return '触发条件已变化'
  if (trigger && ['running', 'waiting', 'unknown'].includes(row.status)) return '会话尚未空闲'
  return ''
}
export function titleRows(state: ClientState, ids: string[], trigger?: Trigger, recentId?: string) {
  return [...new Set(ids)].map(id => {
    const row = state.sessions.find(item => item.id === id)
    const blocked = titleBlocked(state, id, trigger, !!recentId)
    return { id, original: row?.title ?? '', workspace: row?.workspaceTitle ?? '', draft: '', checked: !blocked && (!recentId || recentId === id), blocked, status: blocked, saved: false, restored: false }
  })
}
type Row = ReturnType<typeof titleRows>[number]
export function TitleBatch({ controller, ids, trigger, hidden, recentId, onClose }: {
  controller: BoardControllerFace; ids: string[]; trigger?: Trigger; hidden: string[]; recentId?: string; onClose(): void
}) {
  const [rows, setRows] = useState(() => titleRows(controller.getSnapshot(), ids, trigger, recentId))
  const [model, setModel] = useState<ModelSelection>()
  const [progress, setProgress] = useState('')
  const [warning, setWarning] = useState('')
  const active = useRef<AbortController>()
  const initial = useRef(rows)
  const update = (id: string, patch: Partial<Row>) => setRows(current => current.map(row => row.id === id ? { ...row, ...patch } : row))
  const ready = (r: Row) => !r.blocked && !r.saved && !r.restored
  const valid = (r: Row) => ready(r) && shortTitle.safeParse(r.draft).success && r.draft.trim() !== r.original
  const selected = rows.filter(r => ready(r) && r.checked)
  const apply = selected.filter(valid)
  const run = async (work: Row[], mode: 'generate' | 'save' | 'undo', route: ModelSelection, auto?: Trigger) => {
    if (active.current || !work.length) return
    const job = new AbortController()
    active.current = job
    setWarning('')
    const direct = auto && controller.getSnapshot().board.titleOptions?.direct
    const stop = controller.subscribe(() => {
      const state = controller.getSnapshot()
      const options = state.board.titleOptions
      if (!state.connected || (auto && (!options?.[auto] || (direct && !options.direct)))) job.abort()
    })
    try {
      for (const [index, row] of work.entries()) {
        if (job.signal.aborted) break
        setProgress(`${mode === 'generate' ? '生成' : mode === 'save' ? '保存' : '撤销'} ${index + 1}/${work.length}`)
        const state = controller.getSnapshot()
        const reason = titleBlocked(state, row.id, auto, !!recentId)
        const expected = mode === 'undo' ? row.draft : row.original
        if (reason || state.sessions.find(item => item.id === row.id)?.title !== expected) {
          update(row.id, { status: reason || '标题已变，未覆盖', checked: false }); continue
        }
        try {
          const session = state.sessions.find(s => s.id === row.id)
          let title = numberedTitle(row.draft.trim(), session?.number ?? (splitTitle(row.draft).type ? session?.reservedNumber : undefined))
          if (mode === 'generate') {
            const result = await controller.suggestTitle!(row.id, route, job.signal)
            if (job.signal.aborted) break
            title = numberedTitle(result.title, session?.reservedNumber)
            update(row.id, { draft: title, status: title === expected ? '标题未变' : result.partial ? '基于节选' : '待确认', checked: title !== expected })
            if (!direct || title === expected) continue
          }
          if (job.signal.aborted) break
          const undo = mode === 'undo'
          const ok = await controller.renameSession(row.id, undo ? row.original : title, expected, { undo, trigger: direct ? auto : undefined, signal: job.signal })
          const message = controller.getSnapshot().error
          if (ok) update(row.id, { checked: false, draft: title, saved: !undo, restored: undo, status: message || (undo ? '已撤销' : '已保存') })
          else update(row.id, { status: message || '未保存，可重试', checked: false })
        } catch (e) {
          if (job.signal.aborted) break
          const status = e instanceof Error ? e.message : '生成失败'
          update(row.id, { status, checked: false })
          if (status.includes('默认模型已变化')) { setWarning(status); break }
        }
      }
    } finally {
      stop?.(); active.current = undefined; setProgress('')
      if (job.signal.aborted) setWarning('已停止，已完成的修改仍保留。')
    }
  }
  useEffect(() => {
    const load = new AbortController()
    void controller.titleModel!(load.signal).then(route => {
      if (load.signal.aborted) return
      setModel(route)
      if (trigger) void run(initial.current.filter(r => r.checked), 'generate', route, trigger)
    }).catch(() => { if (!load.signal.aborted) setWarning('无法读取默认模型，请检查配置后重新打开。') })
    return () => { load.abort(); active.current?.abort() }
  }, [controller, trigger])
  const busy = !!progress
  const scope = recentId ? `最近会话共 ${rows.length} 条，请勾选要改名的会话。` : `共 ${rows.length} 条，${hidden.length} 条在当前列表中隐藏。`
  return <Dialog title={trigger ? '自动重命名' : '批量智能重命名'} description={`${scope}逐条发送可见问答给默认模型，长会话使用节选，可能消耗额度。保存后固定原生标题。`} busy={busy} onClose={() => { if (!active.current) onClose() }}>
    <div className="dtw-title-list">
      <p role="status">{model && `${model.provider} / ${model.model} · `}{progress || `已选 ${selected.length} · 可保存 ${apply.length} · 已保存 ${rows.filter(r => r.saved).length}`}</p>
      {warning && <p role="alert">{warning}</p>}
      {rows.map(row => <section key={row.id}>
        <label><input type="checkbox" checked={row.checked} disabled={busy || !ready(row)} onChange={e => update(row.id, { checked: e.target.checked })} />{row.workspace} · {row.original || '未命名会话'}{hidden.includes(row.id) && '（当前隐藏）'}</label>
        <div>{!row.blocked && <input type="text" aria-label={`建议名称：${row.original}`} maxLength={80} placeholder="等待生成或手动填写" disabled={busy || !ready(row)} value={row.draft} onChange={e => update(row.id, { draft: e.target.value, checked: true, status: '已编辑' })} />}
        {row.draft && ready(row) && <TitleType title={row.draft} disabled={busy} change={draft => update(row.id, {draft, checked:true, status:'已编辑'})} />}
        {ready(row) && <button type="button" className="dtw-button" disabled={busy || !model} onClick={() => void run([row], 'generate', model!)}>{row.draft ? '重新生成' : '生成'}</button>}
        {row.saved && <button type="button" className="dtw-button" disabled={busy} onClick={() => void run([row], 'undo', model!)}>撤销</button>}</div>
        {row.status && <small>{row.status}</small>}
      </section>)}
    </div>
    <footer className="dtw-dialog-footer">{busy ? <button type="button" className="dtw-button" onClick={() => active.current?.abort()}>停止后续处理</button> : <>
      <button type="button" className="dtw-button" onClick={onClose}>关闭</button>
      <button type="button" className="dtw-button" disabled={!model || !selected.length} onClick={() => void run(selected, 'generate', model!)}>生成所选（{selected.length}）</button>
      <button type="button" className="dtw-button dtw-button-primary" disabled={!model || !apply.length} onClick={() => void run(apply, 'save', model!)}>确认修改（{apply.length}）</button>
    </>}</footer>
  </Dialog>
}
