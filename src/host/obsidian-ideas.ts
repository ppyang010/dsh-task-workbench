import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, linkSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { Document, isMap, parseDocument } from 'yaml'
import { ideasStateSchema, initialIdeasState, type Idea, type IdeasState } from '../shared/ideas.ts'
import { IdeasStore, openIdeasStore, type IdeasDomainFacility, type IdeasMedium } from './ideas-store.ts'
import { WorkbenchError } from './store.ts'

const noteId = 'dsh_workbench_id'
const foldersFile = '.dsh-workbench-folders.json'
export const ideasConfigName = 'task-workbench-obsidian.json'

interface SavedFile { path: string; raw: string }
interface VaultState {
  state: IdeasState
  notes: Map<string, SavedFile>
  folders?: SavedFile
}
interface FileChange { path: string; previous?: string; text: string }

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
}

function readFile(path: string): string | undefined {
  try {
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK)
    try { return readFileSync(fd, 'utf8') } finally { closeSync(fd) }
  } catch (error) {
    if (missing(error)) return undefined
    throw error
  }
}

function noteParts(raw: string): { yaml: string; body: string } | undefined {
  const header = /^\uFEFF?---\r?\n([\s\S]*?)^---[ \t]*\r?(?:\n|$)/m.exec(raw)
  if (!header || header.index !== 0) return
  return { yaml: header[1]!, body: raw.slice(header[0].length) }
}

/** 版本由文件内容和路径决定，能识别 Obsidian 保存和重命名。 */
function fileVersion(file: SavedFile): number {
  return 1 + Number.parseInt(createHash('sha256').update(file.path).update('\0').update(file.raw).digest('hex').slice(0, 12), 16)
}

function parseNote(file: SavedFile): Idea | undefined {
  const parts = noteParts(file.raw)
  const marker = new RegExp(`^${noteId}:`, 'm')
  if (!parts || !marker.test(parts.yaml)) {
    if (!parts && /^\uFEFF?---\r?\n/.test(file.raw) && marker.test(file.raw)) {
      throw new WorkbenchError('obsidian_invalid_note', '工作台笔记的 YAML 属性未关闭。修正后刷新即可。')
    }
    return
  }
  const doc = parseDocument(parts.yaml)
  if (doc.errors.length || !isMap(doc.contents)) throw new WorkbenchError('obsidian_invalid_note', '工作台笔记包含无效的 YAML 属性，请在 Obsidian 修正后刷新。')
  const data = doc.toJS({ maxAliasCount: 20 })
  return {
    id: data[noteId], title: data.title, content: parts.body, kind: data.kind,
    tags: data.tags ?? [], folderIds: data.folder_ids ?? [], sessionIds: data.session_ids ?? [],
    createdAt: Date.parse(data.created), updatedAt: Date.parse(data.updated),
    trashedAt: data.trashed == null ? null : Date.parse(data.trashed), version: fileVersion(file),
  }
}

function renderNote(idea: Idea, original?: string): string {
  const parts = original === undefined ? undefined : noteParts(original)
  const doc = parts ? parseDocument(parts.yaml) : new Document({})
  doc.set(noteId, idea.id)
  doc.set('title', idea.title)
  doc.set('kind', idea.kind)
  doc.set('tags', idea.tags)
  doc.set('folder_ids', idea.folderIds)
  doc.set('session_ids', idea.sessionIds)
  doc.set('created', new Date(idea.createdAt).toISOString())
  doc.set('updated', new Date(idea.updatedAt).toISOString())
  if (idea.trashedAt === null) doc.delete('trashed')
  else doc.set('trashed', new Date(idea.trashedAt).toISOString())
  return `---\n${doc.toString({ lineWidth: 0 })}---\n${idea.content}`
}

function newNotePath(root: string, idea: Idea): string {
  const title = Array.from(idea.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/^[. ]+|[. ]+$/g, '')).slice(0, 60).join('').trim() || '随记'
  const path = join(root, `${title}.md`)
  return readFile(path) === undefined ? path : join(root, `${title}（${idea.id.slice(0, 8)}）.md`)
}

async function loadVault(root: string): Promise<VaultState> {
  if (await realpath(root) !== root) throw new WorkbenchError('obsidian_unavailable', 'Obsidian 随记目录已更换，请检查配置。')
  const state = initialIdeasState()
  const notes = new Map<string, SavedFile>()
  const files = await readdir(root, { recursive: true, withFileTypes: true })
  const paths = files.filter(file => file.isFile() && file.name.toLowerCase().endsWith('.md'))
    .map(file => join(file.parentPath, file.name)).sort()
  for (const path of paths) {
    if (await realpath(dirname(path)) !== dirname(path)) continue
    const raw = readFile(path)
    if (raw === undefined) continue
    const file = { path, raw }
    const note = parseNote(file)
    if (!note) continue
    if (notes.has(note.id)) throw new WorkbenchError('obsidian_duplicate_id', 'Obsidian 中有两份笔记使用了同一个工作台随记 ID，请保留其中一份的 ID 后刷新。')
    notes.set(note.id, file)
    state.ideas.push(note)
  }
  const path = join(root, foldersFile)
  const raw = readFile(path)
  if (raw !== undefined) state.folders = JSON.parse(raw) as IdeasState['folders']
  const validated = ideasStateSchema.safeParse(state)
  if (!validated.success) throw new WorkbenchError('obsidian_invalid_note', '工作台笔记的属性格式或文件夹关联无效，请修正后刷新。')
  return { state: validated.data, notes, folders: raw === undefined ? undefined : { path, raw } }
}

function conflict(): WorkbenchError {
  return new WorkbenchError('version_conflict', '这条随记已在 Obsidian 更新，已保留工作台草稿，请核对最新内容后再保存。')
}

/** 先暂存所有写入，再核对原文件。新建用硬链接防止覆盖已有文件。 */
function commitFiles(changes: readonly FileChange[]): void {
  const staged: (FileChange & { tmp: string })[] = []
  const applied: FileChange[] = []
  try {
    for (const change of changes) {
      const tmp = join(dirname(change.path), `.dsh-workbench-${randomUUID()}.tmp`)
      writeFileSync(tmp, change.text, { flag: 'wx', mode: 0o600, flush: true })
      staged.push({ ...change, tmp })
    }
    for (const change of staged) if (readFile(change.path) !== change.previous) throw conflict()
    for (const change of staged) {
      if (readFile(change.path) !== change.previous) throw conflict()
      if (change.previous === undefined) linkSync(change.tmp, change.path)
      else renameSync(change.tmp, change.path)
      applied.push(change)
    }
  } catch (error) {
    // 只撤回仍是本次写入内容的文件，保留外部编辑。
    for (const change of applied.reverse()) {
      try {
        if (readFile(change.path) !== change.text) continue
        if (change.previous === undefined) unlinkSync(change.path)
        else {
          const tmp = join(dirname(change.path), `.dsh-workbench-${randomUUID()}.tmp`)
          writeFileSync(tmp, change.previous, { flag: 'wx', mode: 0o600, flush: true })
          if (readFile(change.path) === change.text) renameSync(tmp, change.path)
          else unlinkSync(tmp)
        }
      } catch (rollback) { throw new AggregateError([error, rollback], '随记写入中断，部分文件请在 Obsidian 核对。') }
    }
    throw error
  } finally {
    for (const change of staged) {
      try { unlinkSync(change.tmp) } catch (error) { if (!missing(error)) throw error }
    }
  }
}

async function vaultRoot(directory: string): Promise<string> {
  if (!isAbsolute(directory) || !(await lstat(directory)).isDirectory()) throw new WorkbenchError('obsidian_unavailable', 'Obsidian 随记目录不可用，请检查工作台存储配置。')
  return realpath(directory)
}

/** 导入只写传入的空目录，核对由调用方在切换前完成。 */
export async function initializeObsidianIdeas(directory: string, state: IdeasState): Promise<void> {
  const root = await vaultRoot(directory)
  if ((await readdir(root)).length) throw new Error('迁移目录必须为空')
  const reserved = new Set<string>()
  const changes = state.ideas.map(idea => {
    const preferred = newNotePath(root, idea)
    const path = reserved.has(preferred.toLowerCase()) ? `${preferred.slice(0, -3)}（${idea.id}）.md` : preferred
    reserved.add(path.toLowerCase())
    return { path, text: renderNote(idea) }
  })
  if (state.folders.length) changes.push({ path: join(root, foldersFile), text: JSON.stringify(state.folders, null, 2) + '\n' })
  commitFiles(changes)
}

export async function openObsidianIdeas(directory: string) {
  const root = await vaultRoot(directory)
  let vault = await loadVault(root)
  vault.state.revision = Date.now()
  const medium: IdeasMedium = {
    get: () => vault.state,
    read: async () => { vault = await loadVault(root); return vault.state },
    set: async next => {
      const changes: FileChange[] = []
      const previous = new Map(vault.state.ideas.map(idea => [idea.id, idea]))
      for (const idea of next.ideas) {
        if (isDeepStrictEqual(previous.get(idea.id), idea)) continue
        const existing = vault.notes.get(idea.id)
        const path = existing?.path ?? newNotePath(root, idea)
        if (await realpath(dirname(path)) !== dirname(path)) throw conflict()
        changes.push({ path, previous: existing?.raw, text: renderNote(idea, existing?.raw) })
      }
      if (!isDeepStrictEqual(vault.state.folders, next.folders)) changes.push({
        path: join(root, foldersFile), previous: vault.folders?.raw, text: JSON.stringify(next.folders, null, 2) + '\n',
      })
      commitFiles(changes)
    },
  }
  const store = new IdeasStore(medium)
  return { store, close: () => store.drain() }
}

export async function openConfiguredIdeasStore(facility: IdeasDomainFacility, dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh')) {
  const raw = readFile(resolve(dshHome, ideasConfigName))
  if (raw === undefined) return openIdeasStore(facility)
  const config = JSON.parse(raw)
  if (typeof config?.directory !== 'string') throw new WorkbenchError('obsidian_unavailable', 'Obsidian 随记目录配置无效。')
  return openObsidianIdeas(config.directory)
}
