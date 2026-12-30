import { TitleType } from './TitleType.tsx'
import { numberedTitle } from '../../shared/session-number.ts'
import { useEffect, useRef, useState } from 'react'
import type { BoardControllerFace, ModelSelection } from '../../shared/model.ts'
import { shortTitle } from '../../shared/title.ts'
import { Dialog } from './Dialog.tsx'
import { splitTitle } from '../../shared/session-number.ts'

export function TitleDialog({ controller, sessionId, original, busy, disabled, error, onClose, onSave }: {
  controller: BoardControllerFace; sessionId: string; original: string; busy: boolean; disabled: boolean
  error?: string; onClose(): void; onSave(title: string): Promise<void>
}) {
  const [model, setModel] = useState<ModelSelection>()
  const [draft, setDraft] = useState<string>()
  const [partial, setPartial] = useState(false)
  const [warning, setWarning] = useState('')
  const [generating, setGenerating] = useState(false)
  const active = useRef<AbortController>()
  useEffect(() => {
    const load = new AbortController()
    void controller.titleModel!(load.signal).then(value => {
      if (!load.signal.aborted) setModel(value)
    }).catch(() => { if (!load.signal.aborted) setWarning('无法读取默认模型，请检查连接和模型配置后重新打开。') })
    return () => { load.abort(); active.current?.abort() }
  }, [controller])
  const generate = async () => {
    if (!model || disabled || active.current) return
    const request = new AbortController()
    active.current = request
    setWarning(''); setGenerating(true); controller.clearError()
    try {
      const result = await controller.suggestTitle!(sessionId, model, request.signal)
      if (request.signal.aborted) return
      setDraft(numberedTitle(result.title, session?.reservedNumber)); setPartial(result.partial)
    } catch (cause) {
      if (!request.signal.aborted) setWarning(cause instanceof Error ? cause.message : '生成失败，请重试')
    } finally {
      if (!request.signal.aborted) setGenerating(false)
      active.current = undefined
    }
  }
  const close = () => { if (!busy) { active.current?.abort(); onClose() } }
  const session = controller.getSnapshot().sessions.find(item => item.id === sessionId)
  const valid = shortTitle.safeParse(draft && numberedTitle(draft, session?.number ?? (splitTitle(draft).type ? session?.reservedNumber : undefined)))
  return <Dialog title="AI 智能重命名" description="点击生成后，会将本会话的可见问答发送给 DSH 默认模型，长会话只发节选，可能消耗额度。确认保存后原生标题将固定。" busy={busy} onClose={close}>
    <div className="dtw-rename-form">
      <p>原标题　{original || '未命名会话'}</p>
      {draft !== undefined && <label>会话类型<TitleType title={draft} disabled={busy || generating} change={setDraft} /></label>}
      <p role="status">{model ? `默认模型　${model.provider} / ${model.model}` : warning ? '默认模型不可用' : '正在读取默认模型…'}</p>
      {draft !== undefined && <label>建议名称{partial && '（基于节选）'}<input aria-label="建议名称" value={draft} maxLength={80} disabled={generating || busy} onChange={e => { setDraft(e.target.value); setWarning(''); controller.clearError() }} /></label>}
      {draft !== undefined && !valid.success && <p role="alert">请填写不超过 80 个字符的单行标题。</p>}
      {(warning || error) && <p role="alert" className="dtw-inline-warning">{warning || error}</p>}
      <footer className="dtw-dialog-footer">
        <button type="button" className="dtw-button" disabled={busy} onClick={close}>{generating ? '停止并关闭' : '取消'}</button>
        <button type="button" className="dtw-button" disabled={disabled || generating || !model} onClick={() => void generate()}>{generating ? '生成中…' : draft === undefined ? '生成建议' : '重新生成'}</button>
        <button type="button" className="dtw-button dtw-button-primary" disabled={disabled || generating || !valid.success || valid.data === original} onClick={() => { if (valid.success) void onSave(valid.data) }}>{busy ? '保存中…' : '确认修改'}</button>
      </footer>
    </div>
  </Dialog>
}
