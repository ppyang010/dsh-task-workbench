import { RPC_NAMESPACE } from '../shared/model.ts'
import { formatTurn, marksResult, turnBody, type Mark, type OutlineMode, type TurnBody, type TurnRequest } from '../shared/outline.ts'
import type { RemoteFace } from './controller.ts'
import type { IdeasController } from './ideas-controller.ts'
import { writeSessionClipboard } from './session-copy.tsx'

import { batchMarkdown } from '../shared/outline-groups.ts'
import { z } from 'zod'

type Change = Exclude<TurnRequest, {type:'text'|'batch'|'anchor'}>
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
  async batch(sessionId: string, turns: number[], destination: 'idea'|'download'|'copy') {
    if (!turns.length || turns.length > 500) throw new Error('每次请选择 1 至 500 轮')
    const rows = z.array(turnBody.extend({turn:z.int().positive(),seq:z.int()})).parse(await this.request({type:'batch',sessionId,turns}))
    if (rows.length !== turns.length || rows.some((row,i)=>row.turn!==turns[i])) throw new Error('轮次已变化，请重新选择')
    const content = batchMarkdown(rows,this.snapshot(sessionId))
    const title = `会话摘录 #${turns[0]}${turns.length>1 ? ` 至 #${turns.at(-1)}` : ''}（共 ${turns.length} 轮）`
    if (destination === 'idea') {
      if (content.length > 40000) throw new Error('超过 40000 字符，请减少选择或导出 Markdown')
      if (!this.ideas.getSnapshot().loaded) await this.ideas.refresh()
      this.lifetime.signal.throwIfAborted()
      const ok = await this.ideas.command({type:'createIdea', id:crypto.randomUUID(), value:{title,content,kind:'spark',tags:[],folderIds:[],sessionIds:[sessionId]}})
      if (!ok) throw new Error(this.ideas.getSnapshot().error || '随记保存未确认，请先检查随记库')
      this.message(`已将 ${turns.length} 轮合并到一条随记`)
    } else if (destination === 'copy') {
      if (!await writeSessionClipboard(content)) throw new Error('复制失败，请尝试导出')
      this.message('已复制 Markdown')
    } else {
      const link = document.createElement('a')
      link.download = `${title}.md`
      link.href = URL.createObjectURL(new Blob([content],{type:'text/markdown;charset=utf-8'}))
      document.body.append(link)
      try { link.click() } finally { link.remove(); setTimeout(()=>URL.revokeObjectURL(link.href),60000) }
      this.message('已请求下载，如未弹出可选择复制 Markdown')
    }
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
    const edit = (field:'title'|'note'|'chapter', label:string, name:string, hint:string) => action(label, () => {
      heading.textContent = `第 ${turn} 轮 · ${name}`
      const input = field === 'note' ? document.createElement('textarea') : document.createElement('input')
      input.value = mark?.[field] ?? ''
      input.maxLength = field === 'note' ? 2000 : 120
      input.placeholder = hint
      input.setAttribute('aria-label',name)
      panel.replaceChildren(heading, input)
      const save = action(field === 'title' ? '保存标题' : `保存${name}`, async () => {
        save.disabled = true
        try {
          const value = input.value.trim()
          await this.update(field === 'title' ? {type:'title',sessionId,turn,title:value} : field === 'note' ? {type:'note',sessionId,turn,note:value} : {type:'chapter',sessionId,turn,chapter:value})
          panel.remove(); this.message(field === 'chapter' && value ? '已保存，在大纲「章节」中查看' : `${name}已更新`)
        }
        catch (error) { save.disabled = false; heading.textContent = '保存失败，请重试'; this.report(error) }
      }, false)
      action('取消', () => {})
      input.onkeydown = event => { if (event.key === 'Enter' && !event.isComposing && (field !== 'note' || event.metaKey || event.ctrlKey)) { event.preventDefault(); save.click() } }
      position(); input.focus(); input.select()
    }, false)
    edit('title','修改大纲标题','大纲标题','留空恢复原提问')
    edit('note',mark?.note ? '编辑备注' : '添加备注','备注','补充说明，留空删除备注')
    edit('chapter',mark?.chapter ? '编辑章节' : '从这里新建章节','章节','章节名，留空移除分界')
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
