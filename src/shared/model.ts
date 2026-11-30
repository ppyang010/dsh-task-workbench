import { z } from 'zod'

export const VERSION = '0.22.2'
export const PANEL_ID = 'ppyang010-task-workbench'
export const RPC_NAMESPACE = 'ppyangTaskWorkbench'
export const DOMAIN_NAME = 'ppyang010_task_workbench'
export const COLUMNS = [
  { id: 'focus', title: '我的关注', description: '最近要推进，随时回来继续' },
  { id: 'waiting', title: '等我处理', description: '上块看运行中，下块看等待回应与完成未读；关注原卡片不离开' },
  { id: 'later', title: '暂时搁置', description: '先留着，之后回来继续' },
] as const
export type ColumnId = typeof COLUMNS[number]['id']
export const columnSchema = z.enum(['focus', 'waiting', 'later'])
export const sessionIdSchema = z.string().min(1).max(300).refine(s => s.trim() === s && !/[\u0000-\u001f\u007f]/.test(s), '会话 ID 无效')
export const entrySchema = z.object({
  sessionId: sessionIdSchema,
  columnId: columnSchema,
  note: z.string().max(2000),
  source: z.enum(['manual', 'auto', 'sidechat']),
  addedAt: z.number().finite().nonnegative(),
  updatedAt: z.number().finite().nonnegative(),
  version: z.number().int().min(1),
}).strict()
export const removedEntrySchema = z.object({
  entry: entrySchema,
  removedAt: z.number().finite().nonnegative(),
  beforeSessionId: sessionIdSchema.optional(),
}).strict()
export const LOCKED_DEFAULT_MODEL = { provider: 'magpie-responses', model: 'codex/gpt-6.2-sol', reasoningEffort: 'medium' } as const
const modelIdSchema = z.string().min(1).max(256).refine(value => value.trim() === value)
export const modelSelectionSchema = z.object({ provider: modelIdSchema, model: modelIdSchema, reasoningEffort: modelIdSchema.optional() }).strict()
export type ModelSelection = z.infer<typeof modelSelectionSchema>
export const modelCatalogSchema = z.object({ groups: z.array(z.object({
  id: modelIdSchema,
  name: z.string(),
  models: z.array(z.object({
    id: modelIdSchema,
    name: z.string(),
    reasoning: z.object({ defaultEffort: modelIdSchema.optional(), efforts: z.array(z.object({ id: modelIdSchema, name: z.string() })) }).optional(),
  })),
})), failures: z.array(z.unknown()).default([]) })
export type ModelCatalog = z.infer<typeof modelCatalogSchema>
export const DEFAULT_CHAT_BACKGROUND = '#f3f0e7'
export const chatBackgroundSchema = z.object({ enabled: z.boolean(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/, '请输入六位十六进制颜色') }).strict()
export type ChatBackground = z.infer<typeof chatBackgroundSchema>
export const stateSchema = z.object({
  schemaVersion: z.literal(1),
  revision: z.number().int().nonnegative(),
  settings: z.object({ autoCollect: z.boolean(), autoCollectSidechat: z.boolean().default(false), lockDefaultModel: z.boolean().default(false), defaultModelSelection: modelSelectionSchema.default(LOCKED_DEFAULT_MODEL), copySessionName: z.boolean().default(false), chatBackground: chatBackgroundSchema.default({ enabled: false, color: DEFAULT_CHAT_BACKGROUND }), mirrorActivity: z.boolean().default(true), autoCompleteSummary: z.boolean().default(false) }).strict(),
  entries: z.array(entrySchema).max(20000),
  excludedSessionIds: z.array(sessionIdSchema).max(100000),
  removedEntries: z.array(removedEntrySchema).max(100000).default([]),
}).strict().superRefine((value, ctx) => {
  const seen = new Set<string>()
  for (const item of value.entries) {
    if (seen.has(item.sessionId)) ctx.addIssue({ code: 'custom', message: '关注记录不能重复' })
    seen.add(item.sessionId)
  }
  if (new Set(value.excludedSessionIds).size !== value.excludedSessionIds.length) ctx.addIssue({ code: 'custom', message: '排除名单不能重复' })
  if (value.excludedSessionIds.some(id => seen.has(id))) ctx.addIssue({ code: 'custom', message: '会话不能同时关注和排除' })
  const excluded = new Set(value.excludedSessionIds)
  const removed = new Set<string>()
  for (const { entry } of value.removedEntries) {
    if (removed.has(entry.sessionId)) ctx.addIssue({ code: 'custom', message: '已取消关注快照不能重复' })
    if (!excluded.has(entry.sessionId)) ctx.addIssue({ code: 'custom', message: '已取消关注快照必须属于排除名单' })
    if (seen.has(entry.sessionId)) ctx.addIssue({ code: 'custom', message: '会话不能同时关注和保留取消快照' })
    removed.add(entry.sessionId)
  }
})
export type WatchEntry = z.infer<typeof entrySchema>
export type RemovedEntry = z.infer<typeof removedEntrySchema>
export type BoardState = z.infer<typeof stateSchema>
export function initialState(): BoardState {
  return { schemaVersion: 1, revision: 0, settings: { autoCollect: false, autoCollectSidechat: false, lockDefaultModel: false, defaultModelSelection: { ...LOCKED_DEFAULT_MODEL }, copySessionName: false, chatBackground: { enabled: false, color: DEFAULT_CHAT_BACKGROUND }, mirrorActivity: true, autoCompleteSummary: false }, entries: [], excludedSessionIds: [], removedEntries: [] }
}
export const commandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('add'), sessionIds: z.array(sessionIdSchema).min(1).max(500), columnId: columnSchema }).strict(),
  z.object({ type: z.literal('unfollow'), sessionId: sessionIdSchema }).strict(),
  z.object({ type: z.literal('unfollowMany'), sessionIds: z.array(sessionIdSchema).min(1).max(500) }).strict(),
  z.object({ type: z.literal('restore'), sessionId: sessionIdSchema }).strict(),
  z.object({ type: z.literal('move'), sessionId: sessionIdSchema, columnId: columnSchema, beforeSessionId: sessionIdSchema.optional() }).strict(),
  z.object({ type: z.literal('note'), sessionId: sessionIdSchema, note: z.string().max(2000), expectedVersion: z.number().int().min(1) }).strict(),
  z.object({ type: z.literal('settings'), autoCollect: z.boolean() }).strict(),
  z.object({ type: z.literal('defaultModelLock'), enabled: z.boolean() }).strict(),
  z.object({ type: z.literal('defaultModelSelection'), selection: modelSelectionSchema }).strict(),
  z.object({ type: z.literal('sidechatSettings'), enabled: z.boolean() }).strict(),
  z.object({ type: z.literal('copySettings'), includeName: z.boolean() }).strict(),
  z.object({ type: z.literal('chatBackground'), value: chatBackgroundSchema }).strict(),
  z.object({ type: z.literal('mirrorActivity'), enabled: z.boolean() }).strict(),
  z.object({ type: z.literal('autoCompleteSummary'), enabled: z.boolean() }).strict(),
])
export type Command = z.infer<typeof commandSchema>
export type RuntimeStatus = 'running' | 'waiting' | 'unread' | 'idle' | 'unknown'
export interface SessionView {
  id: string
  title: string
  workspaceId: string
  workspaceTitle: string
  updatedAt: number
  status: RuntimeStatus
  archived: boolean
  missing: boolean
  subagent: boolean
  sidechat?: boolean
  openable: boolean
  waitingLabel?: string
}
export const STATUS_LABELS: Record<RuntimeStatus, string> = { running: '运行中', waiting: '等待回应', unread: '完成未读', idle: '空闲', unknown: '状态未知' }
export interface RuntimeSnapshot { sessions: SessionView[]; ready: boolean; connected: boolean }
export interface ClientState {
  board: BoardState
  sessions: SessionView[]
  loading: boolean
  saving: boolean
  connected: boolean
  runtimeReady: boolean
  error?: string
}
export interface ArchiveItemResult { sessionId: string; title: string; ok: boolean; message: string }
export interface ArchiveBatchResult { items: ArchiveItemResult[]; syncWarning?: string }
export interface BoardControllerFace {
  loadModelCatalog?(signal: AbortSignal): Promise<ModelCatalog>
  archiveSessions?(sessionIds: string[]): Promise<ArchiveBatchResult>
  subscribe(listener: () => void): () => void
  getSnapshot(): ClientState
  refresh(): Promise<void>
  command(command: Command): Promise<boolean>
  openSession(sessionId: string): Promise<boolean>
  renameSession(sessionId: string, title: string): Promise<boolean>
  clearError(): void
}
