import { railRows } from './chat-avatars.ts'

interface Row { dataset: { chatTurn?: string; chatFlowKind?: string } }

/** 按原生轮号聚合可见的行，追问不会替换首个提问。每个聊天视图独立分组。 */
export function turnRanges<T extends Row>(rows: Iterable<T>) {
  const questions = new Map<string, T>()
  const ranges = new Map<string, { first: T; last: T; question?: T }>()
  for (const row of rows) {
    const { chatTurn: turn, chatFlowKind: kind } = row.dataset
    if (!turn || !/^\d+$/.test(turn)) continue
    if (kind === 'user') {
      if (!questions.has(turn)) questions.set(turn, row)
      continue
    }
    const range = ranges.get(turn)
    if (range) range.last = row
    else ranges.set(turn, { first: row, last: row, question: questions.get(turn) })
  }
  return ranges
}

const flowSelector = '[data-conversation-region="chat"] [data-conversation-scroll] [data-slot="conversation.chat.flow"]'
const questionSelector = '[data-chat-flow-kind="user"][data-chat-turn]:not([hidden])'
export const turnLabelWidth = 12
export const lineClearance = 4

function mountLabels(flow: HTMLElement, box: HTMLElement) {
  const doc = box.ownerDocument
  const column = flow.parentElement!
  // 在原生列外放置零高度的同级层，避免改变聊天行的顺序、间距和分页锚点。
  const layer = doc.createElement('div')
  layer.dataset.dtwTurnLabels = ''
  column.before(layer)
  const tracks = new Map<string, HTMLButtonElement>()
  let frame = 0
  function measure() {
    frame = 0
    if (!flow.isConnected || !column.getClientRects().length) return
    const origin = layer.getBoundingClientRect()
    const rows = [...flow.children].filter((row): row is HTMLElement =>
      row instanceof HTMLElement && row.matches(`${questionSelector},${railRows}`) && row.offsetHeight > 0)
    const positions = [...turnRanges(rows)].map(([turn, { first, last, question }]) => {
      const rect = first.getBoundingClientRect()
      const x = rect.left - origin.left + parseFloat(getComputedStyle(first, '::after').left) - turnLabelWidth - lineClearance
      return { turn, question, x, y: rect.top - origin.top, height: last.getBoundingClientRect().bottom - rect.top }
    })
    const stale = new Set(tracks.keys())
    for (const { turn, question, x, y, height } of positions) {
      if (!Number.isFinite(x) || height < 20) continue
      stale.delete(turn)
      let button = tracks.get(turn)
      if (!button) {
        const track = doc.createElement('div')
        button = doc.createElement('button')
        button.type = 'button'
        button.dataset.dtwTurn = turn
        track.append(button)
        layer.append(track)
        tracks.set(turn, button)
      }
      const track = button.parentElement!
      if (track.style.left !== `${x}px`) track.style.left = `${x}px`
      if (track.style.top !== `${y}px`) track.style.top = `${y}px`
      if (track.style.height !== `${height}px`) track.style.height = `${height}px`
      if (button.disabled !== !question) button.disabled = !question
      const title = question ? `回到第 ${turn} 轮提问` : `第 ${turn} 轮`
      if (button.title !== title) {
        button.title = title
        button.setAttribute('aria-label', title)
      }
      button.onclick = () => {
        if (!question || !flow.contains(question) || question.dataset.chatTurn !== turn) return
        box.scrollTop += question.getBoundingClientRect().top - box.getBoundingClientRect().top - 24
      }
    }
    for (const turn of stale) {
      tracks.get(turn)?.parentElement?.remove()
      tracks.delete(turn)
    }
  }
  // 滚动完全交给 sticky，只有换页、增删行、折叠及尺寸改变时才重新量取边界。
  const schedule = () => { frame ||= requestAnimationFrame(measure) }
  const resize = new ResizeObserver(schedule)
  resize.observe(column)
  resize.observe(box)
  const changes = new MutationObserver(records => {
    if (records.some(r => r.target === flow || r.type === 'attributes' || (r.target as Element).parentElement === flow)) schedule()
  })
  changes.observe(flow, { childList: true, subtree: true, attributeFilter: ['data-chat-turn', 'data-chat-flow-kind', 'hidden', 'data-turn-process-hidden'] })
  schedule()
  return { layer, column, box, schedule, dispose() {
    cancelAnimationFrame(frame)
    changes.disconnect()
    resize.disconnect()
    layer.remove()
  } }
}

export function watchTurnLabels(doc: Document) {
  const views = new Map<HTMLElement, ReturnType<typeof mountLabels>>()
  function sync() {
    const flows = new Set(doc.querySelectorAll<HTMLElement>(flowSelector))
    for (const [flow, view] of views) {
      if (flows.has(flow) && view.layer.isConnected && view.column === flow.parentElement && view.box.contains(flow)) continue
      view.dispose()
      views.delete(flow)
    }
    for (const flow of flows) {
      const box = flow.closest<HTMLElement>('[data-conversation-scroll]')
      if (box && !views.has(flow)) views.set(flow, mountLabels(flow, box))
    }
  }
  const observer = new MutationObserver(records => {
    if (records.some(r => r.target instanceof Element && r.target.matches('style[data-dtw-chat-avatars],style[data-dtw-chat-markers]'))) {
      for (const view of views.values()) view.schedule()
    }
    if (records.some(r => [...r.addedNodes, ...r.removedNodes].some(n => n instanceof Element &&
      (n.matches('[data-slot="conversation.chat.flow"]') || n.querySelector('[data-slot="conversation.chat.flow"]'))))) sync()
  })
  observer.observe(doc.body, { childList: true, subtree: true })
  observer.observe(doc.head, { childList: true, subtree: true })
  sync()
  return () => { observer.disconnect(); for (const view of views.values()) view.dispose(); views.clear() }
}
