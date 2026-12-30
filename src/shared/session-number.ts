import { z } from 'zod'
import { sessionIdSchema } from './model.ts'

export const types = ['需求','开发','修复','排查','优化','评审','测试','讨论','调研','学习','文档','其他'] as const
export type SessionType = typeof types[number]
export const numberQuery = z.object({ ids: z.array(sessionIdSchema).max(500) }).strict()
export const numberReply = z.array(z.tuple([sessionIdSchema, z.number().int().positive(), z.boolean()])).max(500)
export const formatNumber = (n: number) => `D${String(n).padStart(4, '0')}`
export function matchesNumber(n: number | undefined, term: string) {
  const match = /^d?0*(\d+)$/i.exec(term)
  return !!n && !!match && Number(match[1]) === n
}
export function withoutNumber(text: string) {
  return text.trim().replace(/^(?:D\d{4,}(?=\s|【|\[|$)\s*)+/i, '').trim()
}
export function splitTitle(text: string) {
  const title = withoutNumber(text)
  const match = /^(?:\[([^\]]+)\]|【([^】]+)】)\s*(.+)$/u.exec(title)
  const type = types.find(item => item === (match?.[1] ?? match?.[2]))
  return { type, body: type && match ? match[3] : title }
}
export function withType(title: string, type?: SessionType) {
  const { body } = splitTitle(title)
  const digits = title.trim().match(/^D(\d{4,})(?=\s|【|\[|$)/i)?.[1]
  const code = digits && `D${digits}`
  return [code, type && `[${type}]`, body].filter(Boolean).join(' ')
}
export function numberedTitle(title: string | undefined, n?: number) {
  if (!n) return title ?? ''
  const code = formatNumber(n)
  const {type, body} = splitTitle(title ?? '')
  return [code, type && `[${type}]`, body].filter(Boolean).join(' ')
}
