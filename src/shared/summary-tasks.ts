import { z } from 'zod'
import { sessionIdeaDraftSchema } from './ideas.ts'
import { sessionIdSchema } from './model.ts'

export const summaryTargetSchema = z.object({ sessionId: sessionIdSchema, title: z.string().trim().min(1).max(300) }).strict()
export type SummaryTarget = z.infer<typeof summaryTargetSchema>
const task = summaryTargetSchema.extend({ ideaId: z.uuid() })
export const summaryTaskSchema = z.discriminatedUnion('status', [
  task.extend({ status: z.literal('running') }).strict(),
  task.extend({ status: z.literal('ready'), draft: sessionIdeaDraftSchema, completionError: z.string().max(500).optional() }).strict(),
  task.extend({ status: z.literal('completing'), draft: sessionIdeaDraftSchema }).strict(),
  task.extend({ status: z.literal('completed') }).strict(),
  task.extend({ status: z.literal('failed'), error: z.string().max(500) }).strict(),
])
export const summaryStateSchema = z.object({ revision: z.number().int().nonnegative(), tasks: z.array(summaryTaskSchema).max(100) }).strict()
export type SummaryTask = z.infer<typeof summaryTaskSchema>
export type SummaryState = z.infer<typeof summaryStateSchema>
export const initialSummaryState = (): SummaryState => ({ revision: 0, tasks: [] })
export const summaryTaskLabel = { running: '生成中', completing: '正在保存并归档', ready: '待确认', completed: '已保存并归档', failed: '生成失败' } as const
export const summaryIsActive = (task: SummaryTask) => task.status === 'running' || task.status === 'completing'
