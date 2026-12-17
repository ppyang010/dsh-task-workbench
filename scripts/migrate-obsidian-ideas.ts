import { isDeepStrictEqual } from 'node:util'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { IDEAS_DOMAIN, ideasStateSchema, type Idea } from '../src/shared/ideas.ts'
import { ideasConfigName, initializeObsidianIdeas, openObsidianIdeas } from '../src/host/obsidian-ideas.ts'

async function absent(path: string): Promise<void> {
  try { await lstat(path) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  throw new Error('目标目录或 Obsidian 存储配置已存在，请先核对，迁移未覆盖任何文件。')
}

function ideaData({ version: _version, ...fields }: Idea) { return fields }

async function migrate(): Promise<void> {
  const [mode, destination, extra] = process.argv.slice(2)
  if ((mode !== '--preview' && mode !== '--apply') || !destination || extra) {
    throw new Error('用法：tsx scripts/migrate-obsidian-ideas.ts --preview|--apply 笔记目录')
  }
  const dshHome = resolve(process.env.DSH_HOME ?? join(homedir(), '.dsh'))
  const original = join(dshHome, 'storages', `${IDEAS_DOMAIN}.json`)
  const config = join(dshHome, ideasConfigName)
  const raw = await readFile(original, 'utf8')
  const envelope = JSON.parse(raw)
  if (envelope?.unit?.name !== IDEAS_DOMAIN) throw new Error('随记存储域标识不匹配')
  const source = ideasStateSchema.parse(envelope.global)
  const ideas = source.ideas.filter(idea => idea.trashedAt === null)
  console.log(JSON.stringify({ 有效随记: ideas.length, 回收站留在备份中: source.ideas.length - ideas.length, 文件夹: source.folders.length }))
  if (mode === '--preview') return

  const parent = await realpath(dirname(resolve(destination)))
  const directory = join(parent, basename(destination))
  await absent(config)
  await absent(directory)
  const backupRoot = join(dshHome, 'repair-backups')
  await mkdir(backupRoot, { recursive: true, mode: 0o700 })
  const backup = await mkdtemp(join(backupRoot, 'workbench-obsidian-'))
  await writeFile(join(backup, basename(original)), raw, { flag: 'wx', mode: 0o600, flush: true })
  const staging = await mkdtemp(join(parent, '.工作台随记迁移-'))
  await initializeObsidianIdeas(staging, { ...source, ideas })
  const { store, close } = await openObsidianIdeas(staging)
  try {
    const restored = await store.readLatest()
    const exported = new Map(restored.ideas.map(idea => [idea.id, ideaData(idea)]))
    if (exported.size !== ideas.length || !isDeepStrictEqual(restored.folders, source.folders)
      || ideas.some(idea => !isDeepStrictEqual(exported.get(idea.id), ideaData(idea)))) {
      throw new Error('迁移校验失败，未切换工作台存储。')
    }
  } finally { await close() }

  if (await readFile(original, 'utf8') !== raw) throw new Error('原随记库在迁移期间有更新，未切换工作台存储。')
  await absent(directory)
  await rename(staging, directory)
  await writeFile(config, JSON.stringify({ directory }, null, 2) + '\n', { flag: 'wx', mode: 0o600, flush: true })
  console.log(JSON.stringify({ 验证通过: ideas.length, 目录: directory, 备份: backup, 配置: config }))
}

await migrate()
