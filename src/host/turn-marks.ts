import { z } from 'zod'
import { markSchema, outlineMode, type TurnRequest } from '../shared/outline.ts'
import { sessionIdSchema } from '../shared/model.ts'
import { WorkbenchError } from './store.ts'

const schema = z.object({ revision: z.int().nonnegative(), mode: outlineMode.optional(), entries: z.array(markSchema.extend({sessionId: sessionIdSchema})).max(50000) }).strict()
type State = z.infer<typeof schema>
interface Medium { get(): unknown; set(value: State): Promise<void> }
interface Facility { open(spec: unknown): Promise<{global: Medium; close(): Promise<void>}> }

/** 显示方式跨会话共用，标题和星标按会话隔离。按字段串行合并，避免不同窗口互相覆盖。 */
export async function openTurnMarks(facility: Facility) {
  const domain = await facility.open({ name: 'ppyang010_task_workbench_turn_marks', version: 1, layout: 'single', tables: {},
    global: { schema, initial: { revision: 0, entries: [] } } })
  let state: State
  try { state = schema.parse(domain.global.get()) } catch (error) { await domain.close(); throw error }
  let tail = Promise.resolve(), closed = false
  function run(request: Exclude<TurnRequest, {type:'text'|'batch'|'anchor'}>) {
    if (closed) throw new WorkbenchError('closed', '大纲标记存储已关闭')
    const {sessionId} = request
    const job = tail.then(async () => {
      let next: State | undefined
      if (request.type === 'mode') {
        if (state.mode !== request.mode) next = { ...state, revision: state.revision + 1, mode: request.mode }
      } else if (request.type !== 'list') {
        const {turn} = request
        const same = (item: State['entries'][number]) => item.sessionId === sessionId && item.turn === turn
        const old = state.entries.find(same)
        const starred = request.type === 'star' ? request.starred : old?.starred ?? false
        const title = request.type === 'title' ? request.title : old?.title ?? ''
        const note = request.type === 'note' ? request.note : old?.note
        const chapter = request.type === 'chapter' ? request.chapter : old?.chapter
        const entries = state.entries.filter(item => !same(item))
        if (starred || title || note || chapter) entries.push({sessionId, turn, starred, title, ...(note && {note}), ...(chapter && {chapter})})
        if (entries.length > 50000) throw new WorkbenchError('limit', '轮次标记已达上限')
        next = { ...state, revision: state.revision + 1, entries }
      }
      if (next) {
        await domain.global.set(structuredClone(next))
        state = next
      }
      return { revision: state.revision, mode: state.mode ?? 'preview', marks: state.entries.filter(item => item.sessionId === sessionId).map(({sessionId: _, ...fields}) => fields) }
    })
    tail = job.then(() => {}, () => {})
    return job
  }
  return { run, async close() { closed = true; await tail; await domain.close() } }
}
