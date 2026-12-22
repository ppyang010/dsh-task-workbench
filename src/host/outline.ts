import type { Artifact, Turn } from '../shared/outline.ts'
import { WorkbenchError } from './store.ts'

interface Message { source?: {kind?: string}; role?: string; content?: {type: string; text?: string}[] }
interface Event { type: string; seq: number; time?: number; data: Message & {turn?: number; message?: Message; files?: Artifact[]} }
type History = {events: Event[]; inheritedEventCount?: number}

export function anchorSeq(history: History, turn: number) {
  const seq = history.events.find((event,index)=>index >= (history.inheritedEventCount ?? 0) && event.type==='turn/start' && event.data.turn===turn)?.seq
  if (!Number.isSafeInteger(seq)) throw new WorkbenchError('missing','原轮次已不可用')
  return seq
}

/** 每批只遍历一次历史。缺失或超限时整批提示，避免导出不完整的正文。 */
export function batchText(history: History, turns: number[]) {
  const wanted = new Set(turns), rows: Turn[] = []
  let size = 0
  for (let i = history.inheritedEventCount ?? 0; i < history.events.length; i++) {
    const {type,data,seq} = history.events[i]
    const turn = data?.turn
    if (type !== 'turn/start' || !turn || !wanted.delete(turn)) continue
    let end = i + 1
    while (end < history.events.length && history.events[end].type !== 'turn/start') end++
    const body = turnText({events:history.events.slice(i,end)},turn)
    size += body.prompt.length + body.response.length
    if (size > 2_000_000) throw new WorkbenchError('limit','所选正文超过 200 万字符，请分批导出')
    rows.push({turn,seq,...body})
    i = end - 1
  }
  if (wanted.size) throw new WorkbenchError('missing','部分轮次不可用，请刷新大纲后重新选择')
  return rows
}

/** 单轮导出直接读取源事件，避免把大纲的截断预览存成随记。 */
export function turnText(history: {events: Event[]; inheritedEventCount?: number}, turn: number) {
  const questions: string[] = []
  let response = '', active = false
  for (let i = history.inheritedEventCount ?? 0; i < history.events.length; i++) {
    const { type, data } = history.events[i]
    if (type === 'turn/start') {
      if (active) break
      active = data.turn === turn
      continue
    }
    if (!active) continue
    if (type === 'turn/end') break
    const user = type === 'user/message' && data.source?.kind === 'user'
    const msg = user ? data : type === 'assistant/message' && data.message?.role === 'assistant' ? data.message : undefined
    if (!Array.isArray(msg?.content)) continue
    const text = msg.content.filter(b => b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n').trim()
    if (!text) continue
    if (user) questions.push(text)
    else response = text
  }
  const prompt = questions.join('\n\n')
  if (!prompt && !response) throw new WorkbenchError('empty', '本轮暂无可用的问答文字')
  if (prompt.length + response.length > 2_000_000) throw new WorkbenchError('limit', '本轮内容过长，请在正文中分段复制')
  return { prompt, response }
}

/** 仅取本人提问和每轮最后一条可见回答。优先最近轮次，限制单次传输的正文大小。 */
export function outlineText(history: {events: Event[]; inheritedEventCount?: number}) {
  const rows: Turn[] = []
  const deliveries = new Map<number, Artifact[]>()
  for (let i = history.inheritedEventCount ?? 0; i < history.events.length; i++) {
    const {type,data} = history.events[i]
    if (type !== 'deliverables/presented' || !data.turn || !Array.isArray(data.files)) continue
    const files = deliveries.get(data.turn) ?? []
    for (const file of data.files) {
      if (typeof file?.path !== 'string' || !file.path || files.some(f=>f.path===file.path)) continue
      files.push({path:file.path, description:typeof file.description==='string' ? file.description.slice(0,240) : undefined})
    }
    deliveries.set(data.turn,files)
  }
  let row: Turn | undefined
  let remaining = 2_000_000
  let partial = false
  for (let i = history.events.length - 1; i >= (history.inheritedEventCount ?? 0); i--) {
    const { type, data, seq, time } = history.events[i]
    if (type === 'turn/start') {
      const files = deliveries.get(data.turn!)
      if ((row || files) && Number.isSafeInteger(data.turn) && Number.isSafeInteger(seq)) rows.push({prompt:'',response:'', ...row, turn: data.turn!, seq, ...(time && {time}), ...(files && {files})})
      row = undefined
      continue
    }
    if (!remaining) { partial = true; row ??= {turn:0,seq:0,prompt:'',response:''}; continue }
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
