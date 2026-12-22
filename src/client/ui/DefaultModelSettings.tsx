import * as React from 'react'
import { CatalogError } from '../controller.ts'
import { WorkspaceModels, type WorkspaceProps } from './WorkspaceModels.tsx'
import { Dialog } from './Dialog.tsx'
import type { BoardController } from '../controller.ts'
import type { BoardControllerFace, Command, ModelCatalog, ModelSelection } from '../../shared/model.ts'

const modelKey = ({ provider, model }: ModelSelection) => JSON.stringify([provider, model])

export function DefaultModelSettings({ selection, enabled, disabled, connected, loadCatalog, command, workspaces, overrides }: WorkspaceProps & {
  selection: ModelSelection
  enabled: boolean
  disabled: boolean
  connected: boolean
  loadCatalog: BoardControllerFace['loadModelCatalog']
  command(command: Command): Promise<boolean>
}): React.ReactElement {
  const [draft, setDraft] = React.useState<ModelSelection>()
  const { catalog, loadError, retry } = useCatalog(loadCatalog, connected)

  const selected = draft ?? selection
  const groups = catalog?.groups ?? []
  const model = groups.find(group => group.id === selected.provider)?.models.find(item => item.id === selected.model)
  const reasoning = model?.reasoning
  const changed = modelKey(selected) !== modelKey(selection) || selected.reasoningEffort !== selection.reasoningEffort
  const effortAvailable = !selected.reasoningEffort || reasoning?.efforts.some(option => option.id === selected.reasoningEffort)
  return <>
    {workspaces && <WorkspaceModels {...{ workspaces, overrides, catalog, disabled, command }} fallback={enabled ? selection : catalog?.default} />}
    <section>
    <strong>固定新会话默认模型</strong>
    <p>未单独设置的工作区使用此全局默认值。开启固定后，在会话内切换模型不会修改全局默认值。</p>
    <div className="dtw-auto">
      <span className="dtw-auto-title">{enabled ? '已固定默认模型' : '跟随 DSH 默认设置'}</span>
      <button type="button" role="switch" className="dtw-switch" aria-label="固定新会话默认模型" aria-checked={enabled} disabled={disabled} onClick={() => {
        void command({ type: 'defaultModelLock', enabled: !enabled })
      }}><span /></button>
    </div>
    <p>已保存 {selection.model} · {selection.provider} · {selection.reasoningEffort ?? '模型默认推理强度'}</p>
    <div className="dtw-default-model-fields">
      <label>模型
        <select value={modelKey(selected)} disabled={disabled || !groups.length} onChange={event => {
          const [provider, modelId] = JSON.parse(event.target.value) as [string, string]
          const next = groups.find(group => group.id === provider)?.models.find(item => item.id === modelId)
          if (next) setDraft({ provider, model: modelId, reasoningEffort: next.reasoning?.defaultEffort })
        }}>
          {!model && <option value={modelKey(selected)} disabled>{selected.model} · {selected.provider}</option>}
          {groups.map(group => <optgroup key={group.id} label={group.name || group.id}>
            {group.models.map(item => <option key={item.id} value={modelKey({ provider: group.id, model: item.id })}>{item.name || item.id}</option>)}
          </optgroup>)}
        </select>
      </label>
      {model && (reasoning?.efforts.length || selected.reasoningEffort) ? <label>推理强度
        <select value={selected.reasoningEffort ?? ''} disabled={disabled} onChange={event => setDraft({ ...selected, reasoningEffort: event.target.value || undefined })}>
          <option value="">模型默认</option>
          {!effortAvailable && <option value={selected.reasoningEffort} disabled>{selected.reasoningEffort}（不可用）</option>}
          {reasoning?.efforts.map(option => <option key={option.id} value={option.id}>{option.name || option.id}</option>)}
        </select>
      </label> : null}
      <button type="button" className="dtw-button" disabled={disabled || !changed || !model || !effortAvailable} onClick={() => {
        void command({ type: 'defaultModelSelection', selection: selected }).then(saved => { if (saved) setDraft(undefined) })
      }}>保存默认模型</button>
    </div>
    {!connected ? <p role="status">与 DSH 的连接已断开，重连后将自动读取模型目录。</p>
      : loadError ? <p role="alert">{loadError} <button type="button" className="dtw-button" onClick={retry}>重试</button></p>
      : !catalog && loadCatalog && connected ? <p role="status">正在读取模型目录…</p>
        : catalog && (!groups.length || catalog.failures.length > 0 || !model) && <p>{!groups.length ? '模型目录暂无可用模型，请检查模型提供方配置。' : !model ? '所选模型当前不可用，请重新选择或刷新目录。' : '部分模型提供方暂不可用。'} <button type="button" className="dtw-button" onClick={retry}>刷新目录</button></p>}
  </section></>
}

export function useCatalog(loadCatalog: BoardControllerFace['loadModelCatalog'], connected: boolean) {
  const [catalog, setCatalog] = React.useState<ModelCatalog>()
  const [loadError, setLoadError] = React.useState<string>()
  const [attempt, retry] = React.useReducer(count => count + 1, 0)
  React.useEffect(() => {
    if (!loadCatalog || !connected) return
    const abort = new AbortController()
    setLoadError(undefined)
    setCatalog(undefined)
    void loadCatalog(abort.signal).then(value => {
      if (!abort.signal.aborted) setCatalog(value)
    }, error => {
      if (!abort.signal.aborted) setLoadError(error instanceof CatalogError ? error.message : '暂时无法加载模型目录。')
    })
    return () => abort.abort()
  }, [loadCatalog, connected, attempt])
  return { catalog, loadError, retry }
}

export function registerWorkspaceModels(menus: any, slots: any, controller: BoardController) {
  let target: string | undefined
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
  const update = (id?: string) => { target = id; for (const listener of listeners) listener() }
  function Editor({ id }: { id: string }) {
    const state = React.useSyncExternalStore(controller.subscribe, controller.getSnapshot)
    const { catalog, loadError, retry } = useCatalog(controller.loadModelCatalog, state.connected)
    const busy = state.loading || state.saving
    return <div className="dtw-root dtw-model-overlay"><Dialog title="工作区默认模型" description="修改仅对这个工作区生效。" busy={busy} onClose={() => update()} className="dtw-dialog-settings">
      <div className="dtw-settings">
        <WorkspaceModels target={id} workspaces={controller.modelWorkspaces} overrides={state.board.workspaceModels} catalog={catalog} fallback={catalog?.default} disabled={busy || !state.connected} command={async command => {
          if (!await controller.command(command)) return false
          update()
          menus.notify('工作区默认模型已更新', true)
          return true
        }} />
        {state.error && <p role="alert">{state.error}</p>}
        {!state.connected ? <p>与 DSH 的连接已断开。</p> : loadError || (catalog && !catalog.groups.length) ? <p>{loadError || '暂无可用模型。'} <button className="dtw-button" onClick={retry}>重试</button></p> : !catalog && <p>正在读取模型目录…</p>}
      </div>
    </Dialog></div>
  }
  function Overlay() {
    const id = React.useSyncExternalStore(subscribe, () => target)
    return id ? <Editor key={id} id={id} /> : null
  }
  return slots.inject('shell.overlay', () => {
    const remove = slots.register({ name: 'shell.overlay', id: 'ppyang-task-workbench.workspace-model' }, Overlay)
    try {
      const unregister = menus.register({ id: 'ppyang-task-workbench.workspace-model', target: 'workspace', order: 180,
        resolve: ({ workspaceId }: { workspaceId: string }) => [{ id: 'workspace-model', label: '工作区默认模型', icon: { key: 'workspace.rename' }, run: () => {
          controller.clearError(); void controller.refresh(); update(workspaceId)
        } }],
      })
      return () => { unregister(); remove() }
    } catch (error) { remove(); throw error }
  })
}
