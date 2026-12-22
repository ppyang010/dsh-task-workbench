import { formatTurn, type Artifact, type Mark, type Turn } from './outline.ts'

export type GroupMode = 'all' | 'chapter' | 'date' | 'files'

/** 按筛选后的升序轮次定位，不改变聊天当前轮次。 */
export function artifactTarget(items:readonly {row:{turn:number}}[],current?:number) {
  if (current===undefined) return items.at(-1)?.row.turn
  let lo=0,hi=items.length
  while (lo<hi) {
    const mid=(lo+hi)>>>1
    if (items[mid].row.turn<=current) lo=mid+1
    else hi=mid
  }
  return items.at(lo-1)?.row.turn
}
export function dayLabel(time?: number, now = new Date()) {
  if (!time || !Number.isFinite(new Date(time).getTime())) return '日期未知'
  const date = new Date(time), yesterday = new Date(now)
  yesterday.setDate(now.getDate()-1)
  if (date.toDateString() === now.toDateString()) return '今天'
  if (date.toDateString() === yesterday.toDateString()) return '昨天'
  return `${date.getFullYear()}年${date.getMonth()+1}月${date.getDate()}日`
}

export function artifactType(path: string) {
  if (/\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i.test(path)) return '图片'
  if (/\.(zip|tgz|tar\.gz|dmg|pkg|exe|apk|ipa|msi|7z)$/i.test(path)) return '安装包与压缩包'
  if (/\.(md|pdf|docx?|xlsx?|pptx?|csv|txt|html?)$/i.test(path)) return '文档'
  return '其他文件'
}

/** 只索引正式交付和回答中的本地文件链接，不访问磁盘。 */
export function artifacts(row: Turn) {
  const files = new Map<string, Artifact>()
  for (const item of row.files ?? []) files.set(item.path,item)
  if (!row.response.includes('](')) return [...files.values()]
  for (const match of row.response.matchAll(/!?\[([^\[\]\n]*)\]\((?:<([^>\n]+)>|([^\s)]+))\)/g)) {
    const path = (match[2] || match[3]).replace(/#L\d+(?:-L?\d+)?$/,'')
    if (!/^(?:\/(?!\/)|[a-z]:[\\/]|\.\.?\/)/i.test(path) || !/\.[a-z0-9]{1,12}$/i.test(path)) continue
    if (!files.has(path)) files.set(path,{path,description:match[1]})
  }
  return [...files.values()]
}

/** 每个大纲实例只保留最近一版索引，增量更新时跳过内容未变的轮次。 */
export function createArtifactIndex() {
  let cache = new Map<number,{response:string;files:Turn['files'];items:Artifact[]}>()
  return (rows:Turn[])=>{
    const next = new Map<number,{response:string;files:Turn['files'];items:Artifact[]}>()
    const result = new Map<number,Artifact[]>()
    for (const row of rows) {
      const old=cache.get(row.turn)
      const entry=old && old.response===row.response && old.files===row.files ? old : {response:row.response,files:row.files,items:artifacts(row)}
      next.set(row.turn,entry)
      if(entry.items.length) result.set(row.turn,entry.items)
    }
    cache=next
    return result
  }
}

const pad = (n:number) => String(n).padStart(2,'0')
export function turnClock(time?:number) {
  if (!time) return
  const d = new Date(time)
  if (!Number.isFinite(d.getTime())) return
  const day = `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`
  const short = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  return {day,short,full:`${day} ${short}:${pad(d.getSeconds())}`}
}

interface Group {id:string; label:string; start?:number}
export function dateGroup(time?:number, now = new Date()): Group {
  const stamp = turnClock(time)
  if (!stamp) return {id:'date-unknown',label:'日期未知'}
  const d = new Date(time!)
  const relative = dayLabel(time,now)
  const year = d.getFullYear() === now.getFullYear() ? '' : `${d.getFullYear()}年`
  const suffix = relative==='今天' || relative==='昨天' ? ` · ${relative}` : ''
  return {id:`date-${stamp.day}`,label:`${year}${d.getMonth()+1}月${d.getDate()}日 周${'日一二三四五六'[d.getDay()]}${suffix}`}
}
export function groupsFor(rows: Turn[], marks: Map<number, Mark>, mode: GroupMode, now = new Date()) {
  const result = new Map<number, Group>()
  let group: Group = {id:'chapter-0',label:'未分章'}
  for (const row of rows) {
    if (mode === 'date') {
      group = dateGroup(row.time,now)
    } else if (mode === 'chapter') {
      const chapter = marks.get(row.turn)?.chapter
      if (chapter) group = {id:`chapter-${row.turn}`,label:chapter,start:row.turn}
    } else break
    result.set(row.turn,group)
  }
  return result
}

export function batchMarkdown(rows: Turn[], marks: Map<number, Mark>) {
  return rows.map(row => {
    const mark = marks.get(row.turn)
    return [`# 第 ${row.turn} 轮${mark?.title ? ` · ${mark.title}` : ''}`, formatTurn(row)].join('\n\n')
  }).join('\n\n---\n\n')
}
