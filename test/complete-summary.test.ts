import assert from 'node:assert/strict'
import test from 'node:test'
import { completeSummary } from '../src/host/complete-summary.ts'
import { IdeasStore } from '../src/host/ideas-store.ts'
import { initialIdeasState } from '../src/shared/ideas.ts'
import type { SummaryTask } from '../src/shared/summary-tasks.ts'

const task: Extract<SummaryTask, { status: 'completing' }> = {
  sessionId: 'source', title: '原会话', ideaId: crypto.randomUUID(), status: 'completing',
  draft: { title: '摘要标题', content: '摘要内容', partial: false },
}

test('自动完成等待随记落盘，归档重试复用同一条随记编号', async () => {
  let durable = initialIdeasState()
  let failSave = true
  let failArchive = true
  let archiveCalls = 0
  const ideas = new IdeasStore({ get: () => durable, set: async next => {
    if (failSave) throw new Error('模拟随记存储失败')
    durable = next
  } })
  const registry = { archivedSessionIds: [] as string[], archiveSession: async (id: string, options: { stopActivity: false }) => {
    archiveCalls++
    assert.deepEqual(options, { stopActivity: false })
    assert.equal(durable.ideas[0].id, task.ideaId)
    assert.deepEqual(durable.ideas[0].sessionIds, [id])
    if (failArchive) throw new Error('模拟归档被拒绝')
    registry.archivedSessionIds.push(id)
  } }
  const signal = new AbortController().signal
  await assert.rejects(completeSummary(task, ideas, registry, signal), /随记保存失败/)
  assert.equal(archiveCalls, 0)
  failSave = false
  await assert.rejects(completeSummary(task, ideas, registry, signal), /随记已保存/)
  failArchive = false
  await completeSummary(task, ideas, registry, signal)
  assert.equal(durable.ideas.length, 1)
  assert.equal(archiveCalls, 2)
  assert.deepEqual(registry.archivedSessionIds, [task.sessionId])
})
