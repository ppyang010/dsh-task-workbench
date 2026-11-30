import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { SummaryTasks } from '../src/host/summary-tasks.ts'
import { initialSummaryState } from '../src/shared/summary-tasks.ts'

const target = { sessionId: 'fixture', title: '后台任务' }
const draft = { title: '草稿', content: '摘要内容', partial: false }

function fixture() {
  let durable = initialSummaryState()
  return { get: () => durable, set: async (value: typeof durable) => { durable = structuredClone(value) } }
}

test('重复提交共用宿主任务，完成后重新打开仍能读到原草稿和点子编号', async () => {
  const medium = fixture()
  const tasks = new SummaryTasks(medium)
  let calls = 0
  let resolve!: (value: typeof draft) => void
  const generate = () => { calls++; return new Promise<typeof draft>(done => { resolve = done }) }
  const [first, duplicate] = await Promise.all([
    tasks.start(target, generate, assert.fail), tasks.start(target, generate, assert.fail),
  ])
  assert.equal(first.tasks[0].status, 'running')
  assert.equal(first.tasks[0].ideaId, duplicate.tasks[0].ideaId)
  assert.equal(calls, 1)
  resolve(draft)
  await setImmediate()
  await tasks.close()
  const reopened = new SummaryTasks(medium)
  const record = (await reopened.recover()).tasks[0]
  assert.deepEqual(record, { ...target, ideaId: first.tasks[0].ideaId, status: 'ready', draft })
  assert.deepEqual((await reopened.remove(record.ideaId)).tasks, [])
  await reopened.close()
})

test('宿主关闭会取消在途生成，重新打开提示重试并复用点子编号', async () => {
  const medium = fixture()
  const tasks = new SummaryTasks(medium)
  let workerSignal: AbortSignal | undefined
  const first = await tasks.start(target, signal => {
    workerSignal = signal
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  }, assert.fail)
  await tasks.close()
  assert.equal(workerSignal?.aborted, true)
  const reopened = new SummaryTasks(medium)
  const recovered = (await reopened.recover()).tasks[0]
  assert.equal(recovered.status, 'failed')
  const retry = await reopened.start(target, async () => draft, assert.fail)
  assert.equal(retry.tasks[0].ideaId, first.tasks[0].ideaId)
  await setImmediate()
  assert.equal(reopened.snapshot().tasks[0].status, 'ready')
  await reopened.close()
})
