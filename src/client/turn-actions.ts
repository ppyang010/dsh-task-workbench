import { RPC_NAMESPACE } from '../shared/model.ts'
import { formatTurn, marksResult, turnBody, type Mark, type OutlineMode, type TurnBody, type TurnRequest } from '../shared/outline.ts'
import type { RemoteFace } from './controller.ts'
import type { IdeasController } from './ideas-controller.ts'
import { writeSessionClipboard } from './session-copy.tsx'

type Change = Exclude<TurnRequest, {type:'text'}>
const empty = new Map<number, Mark>()

export function turnIdea(sessionId: string, turn: number, title: string, body: TurnBody) {
  const content = formatTurn(body)
  if (!content) throw new Error('本轮暂无问答文字')
  if (content.length > 40000) throw new Error('本轮超过随记的 40000 字符上限，未保存。可复制后分段保存。')
  const label = title || Array.from(body.prompt.replace(/\s+/g, ' ')).slice(0, 50).join('') || '会话问答'
  return { title: `#${turn} ${label}`, content, sessionIds: [sessionId], kind: 'spark' as const, tags: [], folderIds: [] }
}

export class TurnActions {
  private mode: OutlineMode = 'preview'
  private modeRevision = -1
  getMode = () => this.mode
  private cache = new Map<string, { revision: number; items: Map<number, Mark> }>()
  private listeners = new Set<() => void>()
  private saving = new Set<string>()
  private lifetime = new AbortController()
  private popup?: HTMLElement
  private toast?: HTMLElement
  private timer?: ReturnType<typeof setTimeout>
  constructor(private rpc: RemoteFace, private ideas: IdeasController) {}
  subscribe = (notify: () => void) => { this.listeners.add(notify); return () => { this.listeners.delete(notify) } }
  snapshot = (id: string) => this.cache.get(id)?.items ?? empty
  private async request(request: TurnRequest) {
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(20000)])
    const reply = await this.rpc.call('/api', `${RPC_NAMESPACE}/turnAction`, {args: {request}}, signal)
    if (!reply?.ok || !reply.value?.ok) throw new Error(reply?.value?.error?.message || '轮次操作失败，请刷新大纲重试')
    return reply.value.value
  }
  async update(change: Change) {
    const {sessionId} = change
    const {revision, marks, mode} = marksResult.parse(await this.request(change))
    if (revision > this.modeRevision) {
      this.modeRevision = revision
      this.mode = mode
    }
    if (revision <= (this.cache.get(sessionId)?.revision ?? -1)) return
    this.cache.set(sessionId, {revision, items: new Map(marks.map(mark => [mark.turn, mark]))})
    for (const notify of this.listeners) notify()
  }
  private message(text: string) {
    if (this.lifetime.signal.aborted) return
    clearTimeout(this.timer)
    this.toast?.remove()
    const toast = this.toast = document.createElement('div')
    toast.className = 'dtw-turn-toast'
    toast.setAttribute('role', 'status')
    toast.textContent = text
    document.body.append(toast)
    this.timer = setTimeout(() => toast.remove(), 3500)
  }
  report = (error: unknown) => this.message(error instanceof Error ? error.message : '轮次操作失败，请重试')
  private async export(sessionId: string, turn: number, title: string, mode: 'prompt'|'response'|'both'|'idea') {
    const key = `${sessionId}:${turn}`
    if (this.saving.has(key)) return this.message('本轮随记正在保存')
    if (mode === 'idea') this.saving.add(key)
    try {
      const body = turnBody.parse(await this.request({type:'text', sessionId, turn}))
      if (mode !== 'idea') {
        const text = mode === 'both' ? formatTurn(body) : body[mode]
        if (!text) throw new Error(mode === 'prompt' ? '本轮暂无提问文字' : '本轮暂无回答文字')
        if (!await writeSessionClipboard(text)) throw new Error('复制失败，请检查剪贴板权限')
        return this.message(`已复制第 ${turn} 轮${mode === 'both' ? '问答' : mode === 'prompt' ? '提问' : '回答'}`)
      }
      const value = turnIdea(sessionId, turn, title, body)
      if (!this.ideas.getSnapshot().loaded) await this.ideas.refresh()
      this.lifetime.signal.throwIfAborted()
      const ok = await this.ideas.command({type:'createIdea', id:crypto.randomUUID(), value})
      if (!ok) throw new Error(this.ideas.getSnapshot().error || '随记库暂不可用，请稍后检查随记列表')
      this.message(`第 ${turn} 轮已保存到随记`)
    } finally { if (mode === 'idea') this.saving.delete(key) }
  }
  async menu(sessionId: string, turn: number, x: number, y: number) {
    this.popup?.remove()
    const panel = this.popup = document.createElement('div')
    panel.popover = 'auto'
    panel.className = 'dtw-turn-menu'
    panel.setAttribute('role','dialog')
    panel.setAttribute('aria-label', `第 ${turn} 轮操作`)
    panel.addEventListener('toggle', () => { if (!panel.matches(':popover-open')) panel.remove() })
    document.body.append(panel)
    const position = () => {
      panel.style.left = `${Math.max(6, Math.min(x, innerWidth - panel.offsetWidth - 8))}px`
      panel.style.top = `${Math.max(6, Math.min(y, innerHeight - panel.offsetHeight - 8))}px`
    }
    const heading = document.createElement('strong')
    heading.textContent = `第 ${turn} 轮`
    panel.append(heading)
    panel.showPopover()
    position()
    try { await this.update({type:'list', sessionId}) }
    catch (error) { panel.remove(); this.report(error); return }
    if (!panel.isConnected || !panel.matches(':popover-open')) return
    const mark = this.snapshot(sessionId).get(turn), title = mark?.title ?? ''
    const action = (label: string, run: () => void | Promise<void>, close = true) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = label
      button.onclick = () => { if (close) panel.remove(); void Promise.resolve(run()).catch(this.report) }
      panel.append(button)
      return button
    }
    const first = action(mark?.starred ? '取消收藏' : '收藏本轮', async () => {
      await this.update({type:'star', sessionId, turn, starred:!mark?.starred})
      this.message(`第 ${turn} 轮已${mark?.starred ? '取消收藏' : '收藏'}`)
    })
    action('修改大纲标题', () => {
      heading.textContent = `第 ${turn} 轮 · 大纲标题`
      const input = document.createElement('input')
      input.value = title
      input.maxLength = 120
      input.placeholder = '留空恢复原提问'
      input.setAttribute('aria-label','大纲标题')
      panel.replaceChildren(heading, input)
      const save = action('保存标题', async () => {
        save.disabled = true
        try { await this.update({type:'title', sessionId, turn, title:input.value}); panel.remove(); this.message('大纲标题已更新') }
        catch (error) { save.disabled = false; heading.textContent = '保存失败，请重试'; this.report(error) }
      }, false)
      action('取消', () => {})
      input.onkeydown = event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); save.click() } }
      position(); input.focus(); input.select()
    }, false)
    panel.append(document.createElement('hr'))
    action('复制我的提问', () => this.export(sessionId, turn, title, 'prompt'))
    action('复制 AI 回答', () => this.export(sessionId, turn, title, 'response'))
    action('复制完整问答', () => this.export(sessionId, turn, title, 'both'))
    panel.append(document.createElement('hr'))
    action('保存本轮到随记', () => this.export(sessionId, turn, title, 'idea'))
    position(); first.focus({preventScroll:true})
  }
  install() {
    document.addEventListener('contextmenu', event => {
      const node = event.target
      if (!(node instanceof HTMLElement)) return
      const left = node.closest<HTMLElement>('button[data-dtw-turn]')
      // 右侧编号是气泡外的伪元素，气泡正文继续使用原生菜单。
      if (!left && !(node.matches('[data-message-bubble]') && event.clientX > node.getBoundingClientRect().right && getComputedStyle(node,'::before').content.includes('#'))) return
      const sessionId = node.closest<HTMLElement>('[data-conversation-session]')?.dataset.conversationSession
      const turn = Number(left?.dataset.dtwTurn ?? node.closest<HTMLElement>('[data-chat-turn]')?.dataset.chatTurn)
      if (!sessionId || !Number.isSafeInteger(turn) || turn < 1) return
      event.preventDefault(); event.stopPropagation()
      void this.menu(sessionId, turn, event.clientX, event.clientY)
    }, {capture:true, signal:this.lifetime.signal})
    return () => {
      this.lifetime.abort(); this.popup?.remove(); this.toast?.remove(); clearTimeout(this.timer)
      this.listeners.clear(); this.cache.clear()
    }
  }
}
