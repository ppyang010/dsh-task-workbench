import { z } from 'zod'
import { sessionIdSchema } from './model.ts'

export const outlineRequest = z.object({ sessionId: sessionIdSchema }).strict()
const turnNumber = z.int().positive()
const title = z.string().trim().max(120).regex(/^[^\r\n]*$/)
const note = z.string().trim().max(2000)
export const markSchema = z.object({ turn: turnNumber, starred: z.boolean(), title, note:note.optional(), chapter:title.optional() }).strict()
export type Mark = z.infer<typeof markSchema>
export const outlineMode = z.enum(['questions', 'preview', 'tree'])
export type OutlineMode = z.infer<typeof outlineMode>
export const marksResult = z.object({ revision: z.int().nonnegative(), marks: z.array(markSchema), mode: outlineMode.default('preview') }).strict()
const turnTargetSchema = outlineRequest.extend({ turn: turnNumber })
export const turnRequest = z.discriminatedUnion('type', [
  outlineRequest.extend({ type: z.literal('list') }),
  outlineRequest.extend({ type: z.literal('mode'), mode: outlineMode }),
  turnTargetSchema.extend({ type: z.literal('star'), starred: z.boolean() }),
  turnTargetSchema.extend({ type: z.literal('title'), title }),
  turnTargetSchema.extend({ type: z.literal('note'), note }),
  turnTargetSchema.extend({ type: z.literal('chapter'), chapter:title }),
  outlineRequest.extend({ type: z.literal('batch'), turns:z.array(turnNumber).min(1).max(500) }),
  turnTargetSchema.extend({ type: z.literal('text') }),
  turnTargetSchema.extend({ type: z.literal('anchor') }),
])
export type TurnRequest = z.infer<typeof turnRequest>
export const turnBody = z.object({ prompt: z.string(), response: z.string() }).strict()
export type TurnBody = z.infer<typeof turnBody>

export function exactTurn(query: string) {
  const hit = /^[#＃](\d+)$/.exec(query.trim())
  return hit ? Number(hit[1]) : undefined
}

/** 仅整理预览开头，搜索、复制和原文定位仍用源文本。 */
export function answerPreview(text: string) {
  const start = text.slice(0, 600).trim()
  return start.replace(/^```[^\n]*\n/, '').replace(/^(?:#{1,6}|[-*+>])\s+/gm, '')
    .replace(/!?\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/(\*\*|__|`)(.+?)\1/g, '$2')
    .replace(/\s+/g, ' ').trim().slice(0, 180) || start.slice(0, 180)
}

export function formatTurn({ prompt, response }: TurnBody) {
  return [prompt && `## 我的提问\n\n${prompt}`, response && `## AI 回答\n\n${response}`].filter(Boolean).join('\n\n')
}
export interface Artifact { path: string; description?: string }
export interface Turn {
  time?: number; files?: Artifact[]
  turn: number; seq: number; prompt: string; response: string
}
export interface Heading { level: number; title: string; index: number }

/** 跳过围栏代码，保留同名标题的顺序。 */
export function headings(text: string): Heading[] {
  const result: Heading[] = []
  let fence = ''
  for (const line of text.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = ''
      continue
    }
    if (marker) { fence = marker; continue }
    const match = /^ {0,3}(#{1,6})\s+(.+)/.exec(line)
    if (!match) continue
    const title = match[2].replace(/\s+#+\s*$/, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*`~]/g, '').trim()
    if (title) result.push({ title, level: match[1].length, index: result.length })
  }
  return result
}

export function mergeTurns(previews: Turn[], full: Turn[]) {
  const map = new Map(full.map(t => [t.turn, t]))
  for (const item of previews) {
    if (!Number.isSafeInteger(item.turn) || !Number.isSafeInteger(item.seq)) continue
    const row = map.get(item.turn)
    map.set(item.turn, { ...item, time:row?.time ?? item.time, files:row?.files ?? item.files, prompt: row?.prompt || item.prompt, response: row?.response || item.response })
  }
  return [...map.values()].filter(t => t.prompt || t.response || t.files?.length).sort((a,b) => a.turn - b.turn)
}

export function matchTurn(row: Turn, query: string, title = '') {
  const key = query.trim().toLowerCase()
  const number = exactTurn(key)
  if (number !== undefined) return row.turn === number
  return !key || title.toLowerCase().includes(key) || row.prompt.toLowerCase().includes(key) || row.response.toLowerCase().includes(key)
}
