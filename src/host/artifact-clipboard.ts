import { execFile } from 'node:child_process'
import { access, constants, stat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { artifacts } from '../shared/outline-groups.ts'
import { sessionIdSchema } from '../shared/model.ts'
import { outlineText } from './outline.ts'
import { WorkbenchError } from './store.ts'

export const fileCopyRequest = z.object({ sessionId: sessionIdSchema, turn: z.number().int().positive(),
  path: z.string().min(1).max(4096).regex(/^[^\x00-\x1f\x7f]+$/) }).strict()

// 路径只作为独立参数传给原生 API，不拼接进脚本。NSURL 同时提供文件 URL 和 Finder 兼容格式。
export const copyScript = `ObjC.import('AppKit'); function run(argv) {
  const board = $.NSPasteboard.generalPasteboard
  const url = $.NSURL.fileURLWithPath(argv[0])
  const files = $.NSArray.arrayWithObject(url)
  board.clearContents
  if (!board.writeObjects(files) || ObjC.unwrap(board.stringForType('public.file-url')) !== ObjC.unwrap(url.absoluteString)) throw Error('write failed')
  return 'ok'
}`

type History = Parameters<typeof outlineText>[0] & { session: { cwd?: string } }
export async function resolveArtifactFile(history: History, turn: number, path: string) {
  const row = outlineText(history).rows.find(r => r.turn === turn)
  if (!row || !artifacts(row).some(f => f.path === path)) throw new WorkbenchError('missing','找不到本轮产物，请刷新大纲后重试')
  const cwd = history.session?.cwd
  if (/^[a-z][\w+.-]*:|^[\\/]{2}/i.test(path) || (!isAbsolute(path) && (!cwd || !isAbsolute(cwd)))) throw new WorkbenchError('invalid_input','找不到本地文件路径')
  const absolute = resolve(cwd ?? '/', path)
  try {
    if (!(await stat(absolute)).isFile()) throw new Error()
    await access(absolute, constants.R_OK)
  } catch { throw new WorkbenchError('missing','文件已移动、已删除或无法读取') }
  return absolute
}

export async function copyArtifactFile(history: History, turn: number, path: string) {
  if (process.platform !== 'darwin') throw new WorkbenchError('unavailable','复制文件需要本机 macOS，可改用复制目录')
  const absolute = await resolveArtifactFile(history, turn, path)
  try {
    const { stdout } = await promisify(execFile)('/usr/bin/osascript',['-l','JavaScript','-e',copyScript,absolute],{ timeout:5000 })
    if (stdout.trim() !== 'ok') throw new Error()
    return true
  } catch { throw new WorkbenchError('unavailable','无法写入文件剪贴板，可复制目录后从访达拖入文件') }
}
