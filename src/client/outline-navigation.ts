import type { Heading, Turn } from '../shared/outline.ts'

export interface Place { turn: number; key?: string; offset: number }

/** 只处理对应主会话，避免侧聊或隐藏窗口中出现相同轮次。 */
export function viewport(sessionId: string) {
  const root = [...document.querySelectorAll<HTMLElement>('[data-conversation-session]')].find(node =>
    node.dataset.conversationSession === sessionId && node.dataset.conversationVariant !== 'embedded' && node.getClientRects().length)
  return root?.querySelector<HTMLElement>('[data-conversation-scroll]') ?? null
}

export function reading(box: HTMLElement): Place | undefined {
  const rows = box.querySelectorAll<HTMLElement>('[data-chat-turn]:not([hidden]):not([hidden] *):not([data-turn-process-hidden])')
  if (!rows.length) return
  const top = box.getBoundingClientRect().top
  let lo = 0, hi = rows.length
  while (lo < hi) {
    const middle = (lo + hi) >>> 1
    if (rows[middle].getBoundingClientRect().top <= top + 36) lo = middle + 1
    else hi = middle
  }
  const row = rows[Math.max(0, lo - 1)]
  return { turn: Number(row.dataset.chatTurn), key: row.dataset.chatNodeKey, offset: row.getBoundingClientRect().top - top }
}

export async function locate(sessionId: string, turn: Turn, load: (seq: number) => Promise<unknown>, signal: AbortSignal, back?: Place, heading?: Heading) {
  const box = viewport(sessionId)
  if (!box) throw new Error('请先打开当前会话的聊天视图')
  const selector = `[data-chat-turn="${turn.turn}"]:not([hidden]):not([hidden] *):not([data-turn-process-hidden])`
  const find = () => {
    const nodes = [...box.querySelectorAll<HTMLElement>(selector)]
    if (back?.key) return nodes.find(node => node.dataset.chatNodeKey === back.key)
    if (heading) {
      const titles = nodes.filter(node => node.dataset.chatFlowKind !== 'user').flatMap(node => [...node.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')])
      const matches = (node: HTMLElement) => node.textContent?.trim() === heading.title
      return titles[heading.index] && matches(titles[heading.index]) ? titles[heading.index] : titles.find(matches)
    }
    return nodes.find(node => node.dataset.chatFlowKind === 'user') ?? nodes[0]
  }
  if (!box.querySelector(selector)) await load(turn.seq)
  signal.throwIfAborted()
  // 等待原生历史分页提交及 Markdown 挂载，按锚点而非旧滚动距离恢复。
  for (let i = 0; i < 60; i++) {
    await new Promise(resolve => setTimeout(resolve, i < 3 ? 20 : 50))
    signal.throwIfAborted()
    if (viewport(sessionId) !== box) throw new Error('聊天视图已切换')
    const node = find()
    if (!node) continue
    const align = () => { box.scrollTop += node.getBoundingClientRect().top - box.getBoundingClientRect().top - (back?.offset ?? 24) }
    align()
    await new Promise(resolve => requestAnimationFrame(resolve))
    signal.throwIfAborted()
    if (!node.isConnected) continue
    align()
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      node.animate?.([{ backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 20%, transparent)' }, { backgroundColor: 'transparent' }], { duration: 1200 })
    }
    return
  }
  throw new Error(heading ? '未找到该标题，请点击所属提问定位' : '历史消息尚未加载完成，请重试')
}
