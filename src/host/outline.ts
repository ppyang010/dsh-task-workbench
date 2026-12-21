import type { Turn } from '../shared/outline.ts'

interface Message { source?: {kind?: string}; role?: string; content?: {type: string; text?: string}[] }
interface Event { type: string; seq: number; data: Message & {turn?: number; message?: Message} }

/** 仅取本人提问和每轮最后一条可见回答。优先最近轮次，限制单次传输的正文大小。 */
export function outlineText(history: {events: Event[]; inheritedEventCount?: number}) {
  const rows: Turn[] = []
  let row: Turn | undefined
  let remaining = 2_000_000
  let partial = false
  for (let i = history.events.length - 1; i >= (history.inheritedEventCount ?? 0); i--) {
    const { type, data, seq } = history.events[i]
    if (type === 'turn/start') {
      if (row && Number.isSafeInteger(data.turn) && Number.isSafeInteger(seq)) rows.push({ ...row, turn: data.turn!, seq })
      row = undefined
      if (!remaining) { partial ||= i > (history.inheritedEventCount ?? 0); break }
      continue
    }
    const question = type === 'user/message' && data.source?.kind === 'user'
    const msg = question ? data : type === 'assistant/message' && data.message?.role === 'assistant' && !row?.response ? data.message : undefined
    if (!Array.isArray(msg?.content)) continue
    const text = msg.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim()
    if (!text) continue
    row ??= { turn: 0, seq: 0, prompt: '', response: '' }
    const part = text.slice(0, remaining)
    remaining -= part.length
    if (text.length > part.length) partial = true
    if (question) row.prompt = part
    else row.response = part
  }
  return { rows: rows.reverse(), partial }
}
