import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { ideasConfigName, initializeObsidianIdeas, openConfiguredIdeasStore, openObsidianIdeas } from '../src/host/obsidian-ideas.ts'
import { initialIdeasState, type IdeaValues } from '../src/shared/ideas.ts'

const id = '4adc5245-4301-47f5-93d5-e73013f6d401'
const otherId = '40a02e77-3232-4c42-bd5c-a26a71fcd087'
const folderId = 'c850f442-c36d-4cd0-99e3-de4130b12a1f'
const idea: IdeaValues = {
  title: '同名：点子', content: '保留原文\r\n\r\n---\r\n\r\n```ts\r\nconst x = 1\r\n```\r\n',
  kind: 'spark', tags: ['原标签'], folderIds: [], sessionIds: ['source-session'],
}

async function directory(t: TestContext) {
  const path = await mkdtemp(join(tmpdir(), 'dsh-obsidian-ideas-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return path
}

test('Obsidian 迁移保留完整正文和会话关联，同名点子分别保存', async t => {
  const root = await directory(t)
  const state = initialIdeasState()
  state.ideas.push(...[id, otherId].map(id => ({ ...idea, id, version: 3, createdAt: 1000, updatedAt: 2000, trashedAt: null })))
  await initializeObsidianIdeas(root, state)
  const { store, close } = await openObsidianIdeas(root)
  t.after(close)
  const read = await store.readLatest()
  assert.equal(read.ideas.length, 2)
  for (const saved of read.ideas) {
    assert.deepEqual(saved.sessionIds, idea.sessionIds)
    assert.equal(saved.title, idea.title)
    assert.equal(saved.content, idea.content)
    assert.equal(saved.updatedAt, 2000)
    assert.equal(saved.createdAt, 1000)
  }
  assert.equal((await readdir(root)).filter(name => name.endsWith('.md')).length, 2)
  await assert.rejects(initializeObsidianIdeas(root, state), /必须为空/)
})

test('直接读取 Obsidian 保存和重命名，工作台草稿不能覆盖更新过的文档', async t => {
  const root = await directory(t)
  const { store, close } = await openObsidianIdeas(root)
  t.after(close)
  const before = await store.command({ type: 'createIdea', id, value: idea })
  const [file] = await readdir(root)
  const oldPath = join(root, file!)
  const renamed = join(root, '在 Obsidian 重命名.md')
  const updated = (await readFile(oldPath, 'utf8')).replace('---\ndsh_workbench_id:', '---\ncustom: 保留该属性\ndsh_workbench_id:').replace('原标签', 'OB标签').replace('保留原文', 'OB 改写')
  await rename(oldPath, renamed)
  await writeFile(renamed, updated)
  await assert.rejects(store.command({ type: 'updateIdea', id, expectedVersion: before.ideas[0]!.version, value: { ...idea, content: '旧草稿' } }), { code: 'version_conflict' })
  assert.equal(await readFile(renamed, 'utf8'), updated)
  const latest = await store.readLatest()
  assert.equal(latest.ideas[0]!.id, id)
  assert.deepEqual(latest.ideas[0]!.tags, ['OB标签'])
  assert.match(latest.ideas[0]!.content, /^OB 改写/)
  assert.ok(latest.revision > before.revision)
  const linked = await store.command({ type: 'linkSession', id, sessionId: 'second-session' })
  assert.match(await readFile(renamed, 'utf8'), /custom: 保留该属性/)
  assert.equal(linked.ideas[0]!.content, latest.ideas[0]!.content)
  assert.deepEqual(linked.ideas[0]!.sessionIds, ['source-session', 'second-session'])
  assert.deepEqual(await readdir(root), ['在 Obsidian 重命名.md'])
})

test('指定目录后只写 Markdown，保留文件夹与回收站语义', async t => {
  const root = await directory(t)
  const home = await directory(t)
  await writeFile(join(home, ideasConfigName), JSON.stringify({ directory: root }))
  const { store, close } = await openConfiguredIdeasStore({ open: async () => { throw new Error('启用 Obsidian 后不能访问旧库') } }, home)
  t.after(close)
  await store.command({ type: 'createFolder', id: folderId, value: { title: '分类', summary: '' } })
  const created = await store.command({ type: 'createIdea', id, value: { ...idea, folderIds: [folderId] } })
  const trashed = await store.command({ type: 'trashIdea', id, expectedVersion: created.ideas[0]!.version })
  assert.notEqual(trashed.ideas[0]!.trashedAt, null)
  const restored = await store.command({ type: 'restoreIdea', id, expectedVersion: trashed.ideas[0]!.version })
  assert.equal(restored.ideas[0]!.trashedAt, null)
  const final = await store.command({ type: 'deleteFolder', id: folderId, expectedVersion: restored.folders[0]!.version })
  assert.deepEqual(final.folders, [])
  assert.deepEqual(final.ideas[0]!.folderIds, [])
  assert.equal(final.ideas[0]!.content, idea.content)
})

test('重复 ID 会报错，未标记的笔记不会被读取为随记', async t => {
  const root = await directory(t)
  await writeFile(join(root, '普通笔记.md'), '# 普通笔记')
  const { store, close } = await openObsidianIdeas(root)
  t.after(close)
  assert.equal((await store.readLatest()).ideas.length, 0)
  await store.command({ type: 'createIdea', id, value: idea })
  const name = (await readdir(root)).find(name => name !== '普通笔记.md')!
  await writeFile(join(root, '复制品.md'), await readFile(join(root, name), 'utf8'))
  await assert.rejects(store.readLatest(), { code: 'obsidian_duplicate_id' })
  await assert.rejects(store.command({ type: 'createIdea', id: otherId, value: idea }), { code: 'obsidian_duplicate_id' })
  assert.equal((await readdir(root)).length, 3)
})
