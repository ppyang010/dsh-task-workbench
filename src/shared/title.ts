import { z } from 'zod'
import { modelSelectionSchema, sessionIdSchema } from './model.ts'

export const titleKey = z.object({ sessionId: sessionIdSchema, requestId: z.string().uuid() }).strict()
export const titleRequest = titleKey.extend({ expectedModel: modelSelectionSchema })
export const directTitleRequest = z.object({ sessionId: sessionIdSchema, original: z.string().min(1).max(4096), trigger: z.enum(['focus', 'completed']) }).strict()
export const shortTitle = z.string().trim().min(1).max(80).regex(/^[^\x00-\x1f\x7f\u2028\u2029]+$/u)
export const titleResult = titleKey.extend({ title: shortTitle, partial: z.boolean(), model: modelSelectionSchema })
