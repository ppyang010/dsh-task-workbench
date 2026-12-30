import { z } from 'zod'
import { sessionIdSchema } from '../shared/model.ts'
import { numberQuery } from '../shared/session-number.ts'
import { isChildSession, type SessionHeader } from './service.ts'

type Header = SessionHeader & { createdAt?: number }
export type NumberRow = { header: Header; blank?: boolean }
// 下标 + 1 即编号。只追加、不压缩，删除、恢复和跨工作区移动都不会释放号码。
const schema = z.object({ since: z.number().int().nonnegative(), ids: z.array(sessionIdSchema), historical: z.number().int().nonnegative() }).strict()
  .refine(v => v.historical <= v.ids.length && new Set(v.ids).size === v.ids.length)
type Ledger = z.infer<typeof schema>
const eligible = (header: Header) => sessionIdSchema.safeParse(header.id).success && header.origin !== 'side' && !isChildSession(header)

export class NumberLedger {
  private state: Ledger
  private byId = new Map<string, number>()
  private tail = Promise.resolve()
  constructor(private medium: { get(): unknown; set(value: Ledger): Promise<void> }) {
    this.state = schema.parse(medium.get())
    this.state.ids.forEach((id, i) => this.byId.set(id, i + 1))
  }
  private enqueue(work: () => Promise<void>) {
    const task = this.tail.then(work)
    this.tail = task.catch(() => {})
    return task
  }
  private async append(ids: string[], since?: number) {
    const all = [...this.state.ids, ...ids]
    const next = { ids: all, since: since ?? this.state.since, historical: since ? all.length : this.state.historical }
    await this.medium.set(next)
    ids.forEach((id, i) => this.byId.set(id, this.state.ids.length + i + 1))
    this.state = next
  }
  initialize(records: NumberRow[], now: number) {
    return this.enqueue(async () => {
      const first = !this.state.since
      const valid = records.filter(({header, blank}) => eligible(header) && !blank && !this.byId.has(header.id))
        .sort((a,b) => (a.header.createdAt ?? 0) - (b.header.createdAt ?? 0) || a.header.id.localeCompare(b.header.id))
      const ids = [...new Set(valid.map(r => r.header.id))]
      if (first || ids.length) await this.append(ids, first ? now : undefined)
    })
  }
  visit(header: Header) {
    return this.enqueue(async () => {
      if (this.state.since && eligible(header) && !this.byId.has(header.id)) await this.append([header.id])
    })
  }
  async read(raw: unknown) {
    const { ids } = numberQuery.parse(raw)
    await this.tail
    return ids.flatMap(id => {
      const n = this.byId.get(id)
      return n ? [[id, n, n <= this.state.historical] as const] : []
    })
  }
  drain() { return this.tail }
  has(id: string) { return this.byId.has(id) }
}

export async function openNumbers(ctx: any) {
  const since = Date.now()
  const domain = await ctx.get('storageDomain').open({ name: 'ppyang010_task_numbers', version: 1, layout: 'single', tables: {},
    global: { schema, initial: { since: 0, ids: [], historical: 0 } } })
  try {
    const ledger = new NumberLedger(domain.global)
    const query = ctx.get('sessionQuery')
    const records: Array<{header: Header}> = await query.listSessions()
    const sessions = ctx.get('sessions', false)
    const projections = ctx.get('sessionProjections', false)
    const mapped: NumberRow[] = []
    for (const {header} of records) {
      if (!eligible(header) || ledger.has(header.id)) continue
      const live = sessions?.get(header.id)
      const meta = live ? query.getListMetadata(live) : projections?.getProjectionsFromCache(header, ['sessionListMetadata'])?.values?.sessionListMetadata
      let blank = meta?.blank
      // 首次加载、缓存缺失时只取宿主投影，不取 events，不恢复运行。
      if (blank === undefined && query.observeSession) {
        try {
          const lease = await query.observeSession(header.id)
          try { blank = lease.projections?.values?.sessionListMetadata?.blank }
          finally { lease[Symbol.dispose]() }
        } catch { ctx.logger?.warn('有会话元数据不可用，暂按已有会话保留编号') }
      }
      mapped.push({ header, blank })
    }
    await ledger.initialize(mapped, since)
    return { ledger, close: async () => { await ledger.drain(); await domain.close() } }
  } catch (e) { await domain.close(); throw e }
}
