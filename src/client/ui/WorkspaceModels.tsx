import * as React from 'react'
import type { BoardControllerFace, BoardState, Command, ModelCatalog, ModelSelection } from '../../shared/model.ts'

export interface WorkspaceProps {
  workspaces?: BoardControllerFace['modelWorkspaces']
  overrides?: BoardState['workspaceModels']
}
type Fields = {
  catalog?: ModelCatalog
  fallback?: ModelSelection
  disabled: boolean
  command(command: Command): Promise<boolean>
}
const key = (value?: ModelSelection | null) => value ? JSON.stringify([value.provider, value.model]) : ''

export function WorkspaceModels({ workspaces, overrides, target, ...fields }: WorkspaceProps & Fields & { target?: string }) {
  const [picked, pick] = React.useState(target)
  let list
  try { list = workspaces?.() } catch { /* 目录加载后由工作台订阅刷新。 */ }
  if (!list) return <section><p>工作区目录尚未就绪。</p></section>
  const id = picked ?? list.current
  const items = list.items
  const current = items.find(item => item.id === id)
  const saved = new Map(overrides?.map(entry => [entry.workspaceId, entry.selection]))
  const names = new Set<string>(), duplicates = new Set<string>()
  for (const item of items) {
    if (names.has(item.title)) duplicates.add(item.title)
    names.add(item.title)
  }
  return <section className="dtw-workspace-model">
    <strong>{target ? current?.title ?? '工作区已不可用' : '工作区默认模型'}</strong>
    <p>仅用于新建对话。未设置或模型不可用时跟随全局默认{fields.fallback ? `（${fields.fallback.model}）` : ''}。</p>
    {!target && <div className="dtw-default-model-fields"><label>工作区
      <select aria-label="选择工作区" value={id} disabled={fields.disabled || !items.length} onChange={event => pick(event.target.value)}>
        {!current && <option value={id} disabled>请选择工作区</option>}
        {items.map(item => <option key={item.id} value={item.id}>{item.title}{duplicates.has(item.title) ? ` · ${item.path || item.id}` : ''}　·　{saved.get(item.id)?.model ?? '跟随全局默认'}</option>)}
      </select>
    </label></div>}
    {current && <WorkspaceChoice key={id} workspaceId={id} saved={saved.get(id)} {...fields} />}
  </section>
}

function WorkspaceChoice({ workspaceId, saved, catalog, disabled, command }: Fields & { workspaceId: string; saved?: ModelSelection }) {
  const [draft, setDraft] = React.useState<ModelSelection | null>()
  const [notice, setNotice] = React.useState('')
  const value = draft === undefined ? saved : draft
  const groups = catalog?.groups ?? []
  const model = groups.find(g => g.id === value?.provider)?.models.find(m => m.id === value?.model)
  const efforts = model?.reasoning?.efforts ?? []
  const valid = !value || (model && (!value.reasoningEffort || efforts.some(e => e.id === value.reasoningEffort)))
  const changed = key(value) !== key(saved) || value?.reasoningEffort !== saved?.reasoningEffort
  function change(next: ModelSelection | null) { setNotice(''); setDraft(next) }
  async function save() {
    if (await command({ type: 'workspaceModel', workspaceId, selection: value ?? null })) {
      setDraft(undefined)
      setNotice(value ? '已保存，下次新建对话时生效。' : '已恢复跟随全局默认。')
    }
  }
  return <>
    <div className="dtw-default-model-fields">
      <label>新对话模型<select aria-label="工作区模型" disabled={disabled || (!groups.length && !saved)} value={key(value)} onChange={event => {
        if (!event.target.value) return change(null)
        const [provider, model] = JSON.parse(event.target.value)
        change({ provider, model, reasoningEffort: groups.find(g => g.id === provider)?.models.find(m => m.id === model)?.reasoning?.defaultEffort })
      }}>
        <option value="">跟随全局默认</option>
        {value && !model && <option disabled value={key(value)}>{value.model} · {value.provider}</option>}
        {groups.map(g => <optgroup key={g.id} label={g.name || g.id}>{g.models.map(m => <option key={m.id} value={key({ provider: g.id, model: m.id })}>{m.name || m.id}</option>)}</optgroup>)}
      </select></label>
      {value && (efforts.length > 0 || value.reasoningEffort) && <label>推理强度<select disabled={disabled} value={value.reasoningEffort ?? ''} onChange={event => change({ ...value, reasoningEffort: event.target.value || undefined })}>
        <option value="">模型默认</option>
        {!valid && <option disabled value={value.reasoningEffort}>{value.reasoningEffort}（不可用）</option>}
        {efforts.map(e => <option key={e.id} value={e.id}>{e.name || e.id}</option>)}
      </select></label>}
      <button type="button" className="dtw-button" disabled={disabled || !valid || !changed} onClick={() => void save()}>保存工作区设置</button>
    </div>
    {catalog && !valid ? <p role="status">模型或推理强度不可用，新对话将使用全局默认。</p> : notice && <p role="status">{notice}</p>}
  </>
}
