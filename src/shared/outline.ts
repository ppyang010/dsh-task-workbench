import { z } from 'zod'
import { sessionIdSchema } from './model.ts'

export const outlineRequest = z.object({ sessionId: sessionIdSchema }).strict()
export interface Turn {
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
    map.set(item.turn, { ...item, prompt: row?.prompt || item.prompt, response: row?.response || item.response })
  }
  return [...map.values()].filter(t => t.prompt || t.response).sort((a,b) => a.turn - b.turn)
}

export function matchTurn(row: Turn, query: string) {
  const key = query.trim().toLowerCase()
  return !key || row.prompt.toLowerCase().includes(key) || row.response.toLowerCase().includes(key)
}
