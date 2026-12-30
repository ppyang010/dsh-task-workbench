import { memo, useEffect, useRef, useState } from 'react'
import type { Artifact } from '../../shared/outline.ts'
import { artifactType } from '../../shared/outline-groups.ts'
export type CopyArtifact = (turn: number, path: string, mode: 'directory' | 'path' | 'file') => Promise<string>

const paths = {
  '图片':'M3 4h18v16H3z M3 16l5-5 5 5 3-3 5 5 M16 8a1.5 1.5 0 1 0 0 .1Z',
  '文档':'M5 3h9l5 5v13H5z M14 3v6h5 M9 13h6 M9 17h4',
  '安装包与压缩包':'M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M8 5l9 5',
  '其他文件':'M5 3h9l5 5v13H5z M14 3v6h5',
}

/** 阅读轮次变化时复用文件区，避免滚动中挂载新按钮。 */
export const ArtifactList = memo(function ArtifactList({files,preview,notify,turn,copy}:{
  turn:number; copy:CopyArtifact
  files:Artifact[]; preview:(path:string)=>Promise<void>; notify:(text:string)=>void
}) {
  const [pending, setPending] = useState<string>()
  const run = async (path:string, mode:Parameters<CopyArtifact>[2]) => {
    if (pending) return
    setPending(path)
    try { notify(await copy(turn,path,mode)) }
    catch (e) { notify(e instanceof Error ? e.message : '复制失败，请重试') }
    finally { setPending(undefined) }
  }
  return <div className="dtw-artifacts">{files.map(({path,description})=>{
    const type=artifactType(path), name=path.split(/[\\/]/).pop() || path
    return <div className="dtw-asset" key={path} data-kind={type}>
      <button type="button" className="dtw-asset-open" aria-label={`预览${type} ${name}`} title={[description,path,'点击预览'].filter(Boolean).join('\n')}
        onClick={()=>void preview(path).catch(err=>notify(err instanceof Error ? err.message : '暂时无法预览，可复制路径查看'))}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d={paths[type]}/></svg>
        <span>{name}</span>
      </button>
      <button type="button" className="dtw-asset-copy" disabled={!!pending} title="复制所在目录（按住 Shift 点击可复制完整文件路径）" aria-label={`复制 ${name} 所在目录`}
        onClick={event=>void run(path,event.shiftKey?'path':'directory')}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18"/></svg></button>
      <button type="button" className="dtw-asset-copy" disabled={!!pending} title="复制文件到剪贴板，可粘贴到微信" aria-label={`复制文件 ${name} 到剪贴板`}
        onClick={()=>void run(path,'file')}>{pending===path?'…':<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V3H4v12h1"/></svg>}</button>
    </div>
  })}</div>
})

/** 沿用聊天图片的同源媒体接口，只加载主动点击的单张图。 */
export function ArtifactImage({path,close}:{path:string;close:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [state,setState]=useState<'loading'|'ready'|'error'>('loading')
  const [zoom,setZoom]=useState(false)
  const url=new URL(`api/file?path=${encodeURIComponent(path)}`,document.baseURI).href
  useEffect(()=>{
    const el=dialog.current!
    el.showModal()
    return ()=>el.close()
  },[])
  return <dialog ref={dialog} className="dtw-picture" aria-label="图片预览" onCancel={close} onClick={e=>{if(e.target===e.currentTarget)close()}}>
    <div className="dtw-picture-bar">
      <strong title={path}>{path.split('/').pop()}</strong>
      {state==='ready' && <button onClick={()=>setZoom(!zoom)}>{zoom?'适应窗口':'原图大小'}</button>}
      <button aria-label="关闭图片预览" autoFocus onClick={close}>关闭</button>
    </div>
    <div className="dtw-picture-body" data-zoom={zoom}>
      {state!=='ready' && <p role="status">{state==='loading'?'正在加载图片…':'图片无法加载，请检查文件是否存在或可访问'}</p>}
      <img hidden={state!=='ready'} alt={path.split('/').pop()} src={url} decoding="async" onLoad={()=>setState('ready')} onError={()=>setState('error')} onClick={()=>setZoom(!zoom)}/>
    </div>
  </dialog>
}
