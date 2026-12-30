import { z } from 'zod'

export const VERSION = '0.46.6'
export const PANEL_ID = 'ppyang010-task-workbench'
export const RPC_NAMESPACE = 'ppyangTaskWorkbench'
export const DOMAIN_NAME = 'ppyang010_task_workbench'
export const BOARD_COLUMNS = [
  { id: 'focus', title: '我的关注', description: '最近要推进，随时回来继续' },
  { id: 'waiting', title: '等我处理', description: '上块看运行中，下块看等待回应与完成未读；关注原卡片不离开' },
  { id: 'later', title: '暂时搁置', description: '先留着，之后回来继续' },
] as const
export const COLUMNS = [...BOARD_COLUMNS, { id: 'completed', title: '阶段完成', description: '阶段已收尾，留待继续或回顾' }] as const
export type ColumnId = typeof COLUMNS[number]['id']
export const boardColumnSchema = z.enum(['focus', 'waiting', 'later'])
export const columnSchema = boardColumnSchema.or(z.literal('completed'))
export const sessionIdSchema = z.string().min(1).max(300).refine(s => s.trim() === s && !/[\u0000-\u001f\u007f]/.test(s), '会话 ID 无效')
export const entrySchema = z.object({
  pinned: z.literal(true).optional(),
  sessionId: sessionIdSchema,
  columnId: columnSchema,
  note: z.string().max(2000),
  source: z.enum(['manual', 'auto', 'sidechat']),
  addedAt: z.number().finite().nonnegative(),
  stageCompletedAt: z.number().finite().nonnegative().optional(),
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
const workspaceKey = z.string().trim().min(1).max(300).regex(/^[^\u0000-\u001f\u007f]+$/)
export const modelCatalogSchema = z.object({ default: modelSelectionSchema.optional().catch(undefined), groups: z.array(z.object({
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
const avatarImage = z.string().max(100000).regex(/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/)
export const chatAvatarsSchema = z.object({
  enabled: z.boolean(), size: z.number().int().min(24).max(48), round: z.boolean(),
  user: avatarImage.optional(), ai: avatarImage.optional(),
}).strict()
export type ChatAvatars = z.infer<typeof chatAvatarsSchema>
export const defaultAvatars: ChatAvatars = { enabled: true, size: 32, round: false }
const lineColor = z.string().regex(/^#[0-9a-fA-F]{6}$/).length(7)
export const chatMarkersSchema = z.object({
  lines: z.boolean(), ai: lineColor, user: lineColor, width: z.number().int().min(1).max(5),
  dividers: z.boolean(), numbers: z.boolean(), sideNumbers: z.boolean().optional(),
}).strict()
export type ChatMarkers = z.infer<typeof chatMarkersSchema>
export const defaultMarkers: ChatMarkers = { lines: true, ai: '#79afe4', user: '#e4a433', width: 2, dividers: true, numbers: true }
export const titleOptionsSchema = z.object({ focus: z.boolean(), completed: z.boolean(), direct: z.boolean() }).strict()
export type TitleOptions = z.infer<typeof titleOptionsSchema>
export const defaultTitleOptions: TitleOptions = { focus: false, completed: false, direct: false }
const titleRecord = z.object({ sessionId: sessionIdSchema, previous: z.string().min(1).max(4096), applied: z.string().min(1).max(80) }).strict()
export type TitleRecord = z.infer<typeof titleRecord>
export const stateSchema = z.object({
  workspaceModels: z.array(z.object({ workspaceId: workspaceKey, selection: modelSelectionSchema }).strict()).max(20000).optional(),
  titleOptions: titleOptionsSchema.optional(),
  titleHistory: z.array(titleRecord).max(20000).optional(),
  revealedNumberIds: z.array(sessionIdSchema).optional(),
  schemaVersion: z.literal(1),
  revision: z.number().int().nonnegative(),
  settings: z.object({ autoCollect: z.boolean(), autoCollectSidechat: z.boolean().default(false), lockDefaultModel: z.boolean().default(false), defaultModelSelection: modelSelectionSchema.default(LOCKED_DEFAULT_MODEL), copySessionName: z.boolean().default(false), chatBackground: chatBackgroundSchema.default({ enabled: false, color: DEFAULT_CHAT_BACKGROUND }), mirrorActivity: z.boolean().default(true), autoCompleteSummary: z.boolean().default(false), chatAvatars: chatAvatarsSchema.optional(), chatMarkers: chatMarkersSchema.optional() }).strict(),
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
export const cardActions = { top: '移到顶部', up: '上移', down: '下移', bottom: '移到底部', pin: '固定置顶', unpin: '取消置顶' } as const
export type CardAction = keyof typeof cardActions
export const commandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('orderCards'), action: z.enum(['top', 'up', 'down', 'bottom', 'pin', 'unpin']),
    expectedRevision: z.number().int().nonnegative(), sessionIds: z.array(sessionIdSchema).min(1).max(500),
    members: z.array(z.object({ sessionId: sessionIdSchema, workspaceId: z.string().max(300) }).strict()).min(1).max(100000),
  }).strict(),
  z.object({ type: z.literal('titleOptions'), value: titleOptionsSchema }).strict(),
  z.object({ type: z.literal('titleHistory'), record: titleRecord, remove: z.boolean() }).strict(),
  z.object({ type: z.literal('add'), sessionIds: z.array(sessionIdSchema).min(1).max(500), columnId: columnSchema }).strict(),
  z.object({ type: z.literal('unfollow'), sessionId: sessionIdSchema }).strict(),
  z.object({ type: z.literal('unfollowMany'), sessionIds: z.array(sessionIdSchema).min(1).max(500) }).strict(),
  z.object({ type: z.literal('organize'), expectedRevision: z.number().int().nonnegative(),
    sessionIds: z.array(sessionIdSchema).min(1).max(500), action: z.enum(['later', 'completed', 'unfollow', 'focus']) }).strict(),
  z.object({ type: z.literal('restore'), sessionId: sessionIdSchema }).strict(),
  z.object({ type: z.literal('move'), sessionId: sessionIdSchema, columnId: columnSchema, beforeSessionId: sessionIdSchema.optional() }).strict(),
  z.object({ type: z.literal('note'), sessionId: sessionIdSchema, note: z.string().max(2000), expectedVersion: z.number().int().min(1) }).strict(),
  z.object({ type: z.literal('settings'), autoCollect: z.boolean() }).strict(),
  z.object({ type: z.literal('defaultModelLock'), enabled: z.boolean() }).strict(),
  z.object({ type: z.literal('defaultModelSelection'), selection: modelSelectionSchema }).strict(),
  z.object({ type: z.literal('workspaceModel'), workspaceId: workspaceKey, selection: modelSelectionSchema.nullable() }).strict(),
  z.object({ type: z.literal('sidechatSettings'), enabled: z.boolean() }).strict(),
  z.object({ type: z.literal('copySettings'), includeName: z.boolean() }).strict(),
  z.object({ type: z.literal('chatBackground'), value: chatBackgroundSchema }).strict(),
  z.object({ type: z.literal('chatAvatars'), value: chatAvatarsSchema }).strict(),
  z.object({ type: z.literal('chatMarkers'), value: chatMarkersSchema }).strict(),
  z.object({ type: z.literal('mirrorActivity'), enabled: z.boolean() }).strict(),
  z.object({ type: z.literal('autoCompleteSummary'), enabled: z.boolean() }).strict(),
])
export type Command = z.infer<typeof commandSchema>
export type RuntimeStatus = 'running' | 'waiting' | 'unread' | 'idle' | 'unknown'
export interface SessionView {
  number?: number
  reservedNumber?: number
  blank?: boolean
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
  /** 仅在当前窗口使用宿主已公开的交互及运行状态，不写入关注存储。 */
  activityDetail?: string
  completionFailed?: boolean
  observedSince?: number
}
export const STATUS_LABELS: Record<RuntimeStatus, string> = { running: '运行中', waiting: '等待回应', unread: '完成未读', idle: '空闲', unknown: '状态未知' }
export interface RuntimeSnapshot { sessions: SessionView[]; ready: boolean; connected: boolean }
export const RECENT_LIMITS = { preview: 6, expanded: 12, stored: 30 } as const
export const recentMinutes = [1, 3, 5, 10, 30, 0] as const
const duration = z.literal(recentMinutes)
// 未设到期时间表示默认预览，0 表示展开后永不自动收起。
export const recentSchema = z.object({ collapsed: z.boolean(), emptiedByUser: z.literal(true).optional(), minutes: duration.optional(), expandedUntil: z.number().int().nonnegative().optional(), visits: z.array(z.object({
  id: sessionIdSchema, at: z.number().int().nonnegative(),
}).strict()).max(RECENT_LIMITS.stored) }).strict()
export const recentRequest = z.discriminatedUnion('type', [
  z.object({ type: z.literal('read') }).strict(),
  z.object({ type: z.literal('visit'), id: sessionIdSchema, initial: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('remove'), id: sessionIdSchema }).strict(),
  z.object({ type: z.literal('collapse'), collapsed: z.boolean() }).strict(),
  z.object({ type: z.literal('expand'), expanded: z.boolean() }).strict(),
  z.object({ type: z.literal('activity') }).strict(),
  z.object({ type: z.literal('duration'), minutes: duration }).strict(),
])
export type RecentState = z.infer<typeof recentSchema>
export type RecentRequest = z.infer<typeof recentRequest>
export type RecentControl = Extract<RecentRequest, { type: 'expand' | 'activity' | 'duration' | 'read' | 'remove' }>
export interface ClientState {
  recent?: RecentState
  recentError?: boolean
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
  modelWorkspaces?(): { current: string; items: { id: string; title: string; path?: string }[] }
  controlRecent?(request: RecentControl): void
  collapseRecent?(collapsed: boolean): void
  loadModelCatalog?(signal: AbortSignal): Promise<ModelCatalog>
  unarchiveSession?(id: string): Promise<boolean>
  archiveSessions?(sessionIds: string[]): Promise<ArchiveBatchResult>
  subscribe(listener: () => void): () => void
  getSnapshot(): ClientState
  refresh(): Promise<void>
  command(command: Command): Promise<boolean>
  openSession(sessionId: string): Promise<boolean>
  titleModel?(signal: AbortSignal): Promise<ModelSelection>
  suggestTitle?(sessionId: string, expectedModel: ModelSelection, signal: AbortSignal): Promise<{ title: string; partial: boolean }>
  renameSession(sessionId: string, title: string, expectedTitle?: string, options?: { undo?: boolean; trigger?: 'focus' | 'completed'; signal?: AbortSignal }): Promise<boolean>
  clearError(): void
}
