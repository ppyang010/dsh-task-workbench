import { RPC_NAMESPACE, type SessionView } from '../shared/model.ts'
import { numberReply, splitTitle } from '../shared/session-number.ts'
import type { RemoteFace } from './controller.ts'

/** 历史会话沿用预留号，仅在有对应的智能分类保存记录时公开。 */
export class NumberDirectory {
  private known = new Map<string, number>()
  private historical = new Set<string>()
  private revealed = new Set<string>()
  private attempts = new Map<string, number>()
  private missing = new Set<string>()
  private retried = new Set<string>()
  private pending = new Set<string>()
  private stop = new AbortController()
  private running = false
  private timer?: ReturnType<typeof setTimeout>
  private notify = new Set<() => void>()
  constructor(private rpc: RemoteFace) {}
  subscribe = (fn: () => void) => { this.notify.add(fn); return () => { this.notify.delete(fn) } }
  get = (id: string) => this.historical.has(id) && !this.revealed.has(id) ? undefined : this.known.get(id)
  preview = (id: string) => this.known.get(id)
  syncHistory(history: readonly {sessionId:string; applied:string}[], retained: readonly string[] = []) {
    const next = new Set([...retained, ...history.filter(row => splitTitle(row.applied).type).map(row => row.sessionId)])
    if (next.size === this.revealed.size && [...next].every(id => this.revealed.has(id))) return
    this.revealed = next
    this.notify.forEach(fn => fn())
  }
  update(list: SessionView[]) {
    for (const s of list) {
      if (s.blank) this.attempts.delete(s.id)
      else if (!s.missing && !s.sidechat && !s.subagent && !this.known.has(s.id) && this.attempts.get(s.id) !== s.updatedAt) {
        this.attempts.set(s.id, s.updatedAt); this.pending.add(s.id); this.missing.delete(s.id); this.retried.delete(s.id)
      }
    }
    if (this.pending.size && !this.running) void this.sync()
  }
  private async sync() {
    this.running = true
    try {
      while (!this.stop.signal.aborted && this.pending.size) {
        const ids = Array.from(this.pending).slice(0, 500)
        ids.forEach(id => this.pending.delete(id))
        try {
          const response = await this.rpc.call('/api', `${RPC_NAMESPACE}/sessionNumbers`, { args: { request: { ids } } }, AbortSignal.any([this.stop.signal, AbortSignal.timeout(20000)]))
          if (!response.ok || !response.value?.ok) throw new Error('编号暂不可用')
          const rows = numberReply.parse(response.value.value)
          if (this.stop.signal.aborted) return
          for (const [id, n, historical] of rows) {
            if (historical) this.historical.add(id)
            this.known.set(id, n); this.pending.delete(id); this.attempts.delete(id); this.missing.delete(id); this.retried.delete(id)
          }
          if (rows.length) this.notify.forEach(fn => fn())
        } catch { ids.forEach(id => this.attempts.delete(id)) }
        for (const id of ids) if (!this.known.has(id) && !this.pending.has(id) && !this.retried.has(id)) this.missing.add(id)
      }
    } finally {
      this.running = false
      if (!this.stop.signal.aborted && this.missing.size && !this.timer) {
        this.timer = setTimeout(() => {
          this.timer = undefined
          const retry = [...this.missing]; this.missing.clear()
          for (const id of retry) if (!this.known.has(id)) { this.pending.add(id); this.retried.add(id) }
          if (!this.running) void this.sync()
        }, 1200)
      }
    }
  }
  dispose() { this.stop.abort(); clearTimeout(this.timer); this.notify.clear() }
}
