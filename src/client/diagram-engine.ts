import { diagramDigest, beautifulDigest, DiagramCache, maxDiagramLength, supportsBeautiful, type DiagramKind } from '../shared/diagram.ts'
import { RPC_NAMESPACE } from '../shared/model.ts'
import type { RemoteFace } from './controller.ts'

// 仅在首次出图时通过已认证的宿主通道取静态资源。图表源码始终留在本机页面。
async function loadLibrary(rpc: RemoteFace, signal: AbortSignal, kind: DiagramKind) {
  const method = kind === 'beautiful' ? 'beautifulChunk' : 'diagramChunk'
  const part = async (index: number) => {
    const reply = await rpc.call('/api', `${RPC_NAMESPACE}/${method}`, { args: { index } }, signal)
    if (!reply?.ok || !reply.value?.ok) throw new Error('无法加载本地图表组件')
    const { data, count } = reply.value.value
    if (!Number.isInteger(count) || count < 1 || count > 8 || typeof data !== 'string') throw new Error('图表资源异常')
    return { count, bytes: Uint8Array.from(atob(data), c => c.charCodeAt(0)) }
  }
  const first = await part(0)
  const rest = await Promise.all(Array.from({ length: first.count - 1 }, (_, i) => part(i + 1)))
  const stream = new Blob([first, ...rest].map(v => v.bytes)).stream().pipeThrough(new DecompressionStream('gzip'))
  const bytes = await new Response(stream).arrayBuffer()
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join('')
  if (digest !== (kind === 'beautiful' ? beautifulDigest : diagramDigest)) throw new Error('图表组件校验未通过')
  return new TextDecoder().decode(bytes)
}

// 固定脚本与用户输入分开传输。沙箱没有同源权限，禁止联网、导航弹窗及表单提交。
const bridge = String.raw`
const beautiful=typeof dtwBeauty!=='undefined';
if(!beautiful) mermaid.initialize({startOnLoad:false,securityLevel:'strict',htmlLabels:false});
function modern(code,dark) {
  const palette=dark
    ? {bg:'#1c2026',fg:'#e7ebf1',line:'#94a1b5',accent:'#83cbb3',muted:'#b1bbcc',surface:'#28323b',border:'#516371'}
    : {bg:'#f8fafb',fg:'#202c39',line:'#72859b',accent:'#277866',muted:'#526479',surface:'#ffffff',border:'#b5c6d3'};
  if (/^\s*(flowchart|graph)\b/i.test(code)) {
    const graph=dtwBeauty.parseMermaid(code);
    const links=code.split('\n').filter(l=>!l.trim().startsWith('%%')).join('\n').match(/-->|==>|-\.->|---/g);
    if(!graph.nodes.size || graph.edges.length<(links?.length||0))return null;
  }
  const svg=dtwBeauty.renderMermaidSVG(code,{...palette,font:'system-ui',padding:24,interactive:false})
    .replace(/@import\s+url\([^)]*\)\s*;?/gi,'');
  if (!/<(?:text|path|rect|circle)\b/.test(svg) || /\b(?:NaN|Infinity)\b|<foreignObject\b|@import/i.test(svg)) return null;
  const doc=new DOMParser().parseFromString(svg,'image/svg+xml');
  if(doc.querySelector('parsererror') || doc.documentElement.localName!=='svg')return null;
  return svg;
}
window.addEventListener('message',event=>{
  if(event.source!==parent || !event.ports.length)return;
  const port=event.ports[0];
  port.onmessage=async({data})=>{
    const box=document.getElementById('plot');
    try {
      let svg;
      if(beautiful) svg=modern(data.code,data.dark);
      else {
        mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:data.dark?'dark':'default',htmlLabels:false,flowchart:{htmlLabels:false},maxTextSize:50000,maxEdges:500,suppressErrorRendering:true});
        svg=(await mermaid.render('dtwgraph',data.code,box)).svg;
      }
      port.postMessage(svg && svg.length<=3000000?svg:null);
    } catch {port.postMessage(null)} finally {box.replaceChildren()}
  };
  port.postMessage('ready');
},{once:true});`

function sandbox(source: string) {
  const frame = document.createElement('iframe')
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.setAttribute('aria-hidden', 'true'); frame.tabIndex = -1
  frame.style.cssText = 'position:fixed;left:-20000px;top:0;width:1100px;height:720px;visibility:hidden;pointer-events:none;border:0'
  const channel = new MessageChannel()
  const port = channel.port1
  const wait = (ms: number) => new Promise<string | null>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('图表组件超时，请重试')), ms)
    port.onmessage = ({ data }) => { clearTimeout(timeout); resolve(data) }
  })
  const ready = wait(12000)
  frame.onload = () => frame.contentWindow?.postMessage('connect', '*', [channel.port2])
  frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><div id="plot"></div><script>${source}\n${bridge}</script>`
  document.body.append(frame)
  return {
    ready,
    async draw(code: string, dark: boolean) {
      const result = wait(15000)
      port.postMessage({ code, dark })
      return result
    },
    close() { port.close(); frame.remove() },
  }
}

export class DiagramEngine {
  private readonly cache = new DiagramCache()
  private readonly stop = new AbortController()
  private frames = new Map<DiagramKind, ReturnType<typeof sandbox>>()
  private tail = Promise.resolve()
  constructor(private rpc: RemoteFace) {}
  clear() { this.cache.clear() }
  dispose() { this.stop.abort(); this.frames.forEach(frame => frame.close()); this.frames.clear(); this.clear() }
  private async draw(kind: DiagramKind, code: string, dark: boolean, check: () => void) {
    let frame = this.frames.get(kind)
    if (!frame) {
      const source = await loadLibrary(this.rpc, AbortSignal.any([this.stop.signal, AbortSignal.timeout(20000)]), kind)
      check()
      frame = sandbox(source)
      this.frames.set(kind, frame)
    }
    let svg: string | null
    try {
      if (await frame.ready !== 'ready') throw new Error('图表组件未就绪')
      check()
      svg = await frame.draw(code, dark)
    } catch (error) {
      this.frames.delete(kind); frame.close(); throw error
    }
    check()
    if (!svg || !/^<svg\b/.test(svg) || /<script\b|<iframe\b|\son\w+\s*=/i.test(svg)) throw new Error('无法绘制，请检查 Mermaid 语法')
    const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
    if (kind === 'beautiful') {
      const image = new Image()
      image.src = url
      await image.decode()
    }
    return url
  }
  render(code: string, dark: boolean, signal: AbortSignal, cacheEnabled: () => boolean) {
    const work = this.tail.then(async () => {
      const check = () => { signal.throwIfAborted(); this.stop.signal.throwIfAborted() }
      check()
      if (code.length > maxDiagramLength) throw new Error('源码超过安全上限，请拆分图表')
      const key = (dark ? 'd' : 'l') + code
      const hit = cacheEnabled() && this.cache.get(key)
      if (hit) return hit
      let url: string | undefined
      if (supportsBeautiful(code)) {
        try { url = await this.draw('beautiful', code, dark, check) }
        catch { check() } // 不支持的图形、语法或资源不可用时，原样交给原生引擎。
      }
      url ??= await this.draw('native', code, dark, check)
      check()
      if (cacheEnabled()) this.cache.set(key, url)
      return url
    })
    this.tail = work.then(() => {}, () => {})
    return work
  }
}
