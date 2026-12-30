/** 使用原生会话文件资源地址。路径中的井号、问号等仅作为文件名处理。 */
export function artifactPath(path:string, cwd?:string) {
  if (!path || /^[\\/]{2}|[\x00-\x1f\x7f]/.test(path) || (/^[a-z][\w+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path))) {
    throw new Error('此路径不支持本地预览')
  }
  let absolute = path.replace(/\\/g,'/')
  if (!/^(?:\/|[a-z]:\/)/i.test(absolute)) {
    if (!cwd) throw new Error('找不到会话工作目录，请复制路径查看')
    absolute = `${cwd.replace(/\\/g,'/').replace(/\/+$/,'')}/${absolute}`
  }
  const parts:string[]=[]
  for (const part of absolute.split('/')) {
    if (!part || part==='.') continue
    if (part==='..') { if (parts.length && !/^[a-z]:$/i.test(parts.at(-1)!)) parts.pop() }
    else parts.push(part)
  }
  return (absolute.startsWith('/')?'/':'')+parts.join('/')
}

export function artifactDirectory(absolute: string) {
  const index = absolute.lastIndexOf('/')
  if (index < 0) throw new Error('找不到文件所在目录')
  return absolute.slice(0, index === 0 || (index === 2 && absolute[1] === ':') ? index + 1 : index)
}

export function artifactAddress(sessionId:string,path:string) {
  const encode = (s:string)=>encodeURIComponent(s).replace(/%3A/gi,':')
  return `dsh-resource://file/session/${encode(sessionId)}/${path.split('/').map(encode).join('/')}`
}

export function sessionPath(ctx:any,sessionId:string,path:string) {
  const sessions=ctx.get('sessions')
  const state=sessions.list.getSnapshot()
  const live=sessions.binding(sessionId)?.session.projections.faceOf('workingDirectory').getSnapshot()
  const cwd=[live,state.projectionsBySession?.[sessionId]?.values?.workingDirectory,
    state.byId[sessionId]?.projectionValues?.workingDirectory,state.byId[sessionId]?.cwd].find(v=>typeof v==='string' && v)
  return artifactPath(path,cwd)
}
