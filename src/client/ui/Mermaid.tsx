import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { DiagramEngine } from '../diagram-engine.ts'
import { complexDiagram } from '../../shared/diagram.ts'
import { writeSessionClipboard } from '../session-copy.tsx'
import type { RemoteFace } from '../controller.ts'

const key = 'dtw.mermaid.v1'
const delays = [300, 500, 1000, 2000]
const defaults = { enabled: true, auto: false, delay: 500, guard: true, cache: true }
function initial() {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '{}')
    return { enabled: value.enabled !== false, auto: value.auto === true, delay: delays.includes(value.delay) ? Number(value.delay) : 500, guard: value.guard !== false, cache: value.cache !== false }
  } catch { return defaults }
}
let settings = initial()
let engine: DiagramEngine | undefined
const subscribers = new Set<() => void>()
const subscribe = (fn: () => void) => { subscribers.add(fn); return () => { subscribers.delete(fn) } }
const snapshot = () => settings
function useSettings() { return useSyncExternalStore(subscribe, snapshot, snapshot) }

export function DiagramSettings() {
  const value = useSettings()
  const [warning, setWarning] = useState(false)
  const change = (patch: Partial<typeof defaults>) => {
    settings = { ...settings, ...patch }
    if (!settings.cache || !settings.enabled) engine?.clear()
    try { localStorage.setItem(key, JSON.stringify(settings)); setWarning(false) } catch { setWarning(true) }
    subscribers.forEach(fn => fn())
  }
  return <section><strong>代码块与图表</strong>
    <p>优先使用 Beautiful Mermaid，自动跟随界面深浅色，不支持时使用原生 Mermaid。默认点击后渲染，自动模式只处理停稳后的可见图表。</p>
    <label className="dtw-policy">Mermaid 渲染<select aria-label="Mermaid 渲染" value={!value.enabled ? 'off' : value.auto ? 'auto' : 'manual'} onChange={event => change({ enabled: event.target.value !== 'off', auto: event.target.value === 'auto' })}>
      <option value="manual">手动点击</option><option value="auto">可视区域延迟自动渲染</option><option value="off">关闭</option>
    </select></label>
    {value.enabled && value.auto && <><label className="dtw-policy">停留时间<select aria-label="图表停留时间" value={value.delay} onChange={event => change({ delay: Number(event.target.value) })}>{delays.map(ms => <option key={ms} value={ms}>{ms} 毫秒</option>)}</select></label>
      <label className="dtw-policy">复杂图表仅手动渲染<input type="checkbox" checked={value.guard} onChange={event => change({ guard: event.target.checked })} /></label></>}
    {value.enabled && <label className="dtw-policy">内存缓存（最多 16 张）<input type="checkbox" checked={value.cache} onChange={event => change({ cache: event.target.checked })} /></label>}
    {warning && <p role="alert">本机存储不可用，设置只在当前窗口生效。</p>}
  </section>
}

// 仅自动模式挂载一个共享观察器。快速滚动只重置一个计时器，不扫描消息区。
const visible = new Set<Element>()
const waiting = new Map<Element, { run(): void; cancel(): void }>()
let observer: IntersectionObserver | undefined
let timer: ReturnType<typeof setTimeout> | undefined
function restart() {
  clearTimeout(timer)
  if (!visible.size || document.hidden) return
  timer = setTimeout(() => {
    if (document.hidden) return
    for (const node of visible) if (node.isConnected) waiting.get(node)?.run()
  }, settings.delay)
}
function watch(node: HTMLElement, run: () => void, cancel: () => void) {
  if (!observer) {
    observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting && waiting.has(entry.target)) visible.add(entry.target)
        else { visible.delete(entry.target); waiting.get(entry.target)?.cancel() }
      }
      restart()
    })
    window.addEventListener('scroll', restart, { capture: true, passive: true })
    document.addEventListener('visibilitychange', restart)
  }
  waiting.set(node, { run, cancel }); observer.observe(node)
  return () => {
    observer?.unobserve(node); waiting.delete(node); visible.delete(node)
    if (!waiting.size) stopWatching()
  }
}
function stopWatching() {
  clearTimeout(timer); observer?.disconnect(); observer = undefined; waiting.clear(); visible.clear()
  window.removeEventListener('scroll', restart, true)
  document.removeEventListener('visibilitychange', restart)
}

function saveImage(img: HTMLImageElement) {
  const canvas = document.createElement('canvas')
  const scale = Math.min(3, 4096 / Math.max(img.naturalWidth, img.naturalHeight))
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('无法导出')
  context.fillStyle = getComputedStyle(img).backgroundColor; context.fillRect(0,0,canvas.width,canvas.height)
  context.drawImage(img, 0, 0, canvas.width, canvas.height)
  const link = document.createElement('a'); link.download = 'mermaid.png'; link.href = canvas.toDataURL('image/png'); link.click()
}

export interface FenceProps { code: string; streaming?: boolean; children?: ReactNode }

// 只为已显示的图表按需订阅主题。整个窗口共享监听器，不扫描对话或重新挂载源码。
const themeListeners = new Set<() => void>()
let themes: MutationObserver | undefined
function subscribeTheme(listener: () => void) {
  themeListeners.add(listener)
  if (!themes) {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    themes = new MutationObserver(notifyTheme)
    const options = { attributes: true, attributeFilter: ['data-ds-dark-theme', 'data-theme', 'data-color-scheme', 'class'] }
    themes.observe(document.body, options); themes.observe(document.documentElement, options)
    media.addEventListener('change', notifyTheme)
    themeMedia = media
  }
  return () => {
    themeListeners.delete(listener)
    if (!themeListeners.size) {
      themes?.disconnect(); themes = undefined
      themeMedia?.removeEventListener('change', notifyTheme); themeMedia = undefined
    }
  }
}
let themeMedia: MediaQueryList | undefined
function notifyTheme() { themeListeners.forEach(fn => fn()) }
function darkMode(node: HTMLElement) {
  if (document.body.hasAttribute('data-ds-dark-theme')) return true
  const explicit = node.closest('[data-theme="dark"],[data-theme="light"],[data-color-scheme="dark"],[data-color-scheme="light"],.light,.dark')
  if (explicit) return explicit.matches('[data-theme="dark"],[data-color-scheme="dark"],.dark')
  // 读取外层聊天主题，避免已出图的卡片把自身的旧配色反馈给主题判断。
  const scheme = getComputedStyle(node.parentElement ?? document.body).colorScheme
  return scheme === 'dark' || (scheme !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches)
}
export function MermaidFence({ code, streaming, children }: FenceProps) {
  const prefs = useSettings()
  if (!prefs.enabled || streaming || !code?.trim()) return <>{children}</>
  return <Diagram key={code} code={code} prefs={prefs}>{children}</Diagram>
}

function Diagram({ code, children, prefs }: FenceProps & { prefs: typeof defaults }) {
  const root = useRef<HTMLDivElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const [url, setUrl] = useState('')
  const [source, setSource] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [size, setSize] = useState<number>()
  const pending = useRef<AbortController | null>(null)
  const drawnDark = useRef<boolean>()
  const manual = prefs.guard && complexDiagram(code)
  const render = (auto: boolean) => {
    const node = root.current
    if (!node || !engine || pending.current) return
    const controller = new AbortController()
    pending.current = controller
    const dark = darkMode(node)
    const height = node.querySelector<HTMLElement>('.dtw-graph-source')?.offsetHeight || node.parentElement?.nextElementSibling?.getBoundingClientRect().height
    setBusy(true); setError(''); setNotice('')
    void engine.render(code, dark, controller.signal, () => settings.cache).then(data => {
      if (controller.signal.aborted) return
      drawnDark.current = dark
      setSize(auto ? height || size : undefined); setUrl(data); setSource(false)
    }, reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error && /[\u4e00-\u9fa5]/.test(reason.message) ? reason.message : '图表加载失败，请重试')
    }).finally(() => {
      if (pending.current === controller) { pending.current = null; setBusy(false) }
    })
    return controller
  }
  useEffect(() => () => { pending.current?.abort(); pending.current = null }, [])
  useEffect(() => {
    if (!prefs.auto || manual || source || url || error || !root.current || typeof IntersectionObserver === 'undefined') return
    let automatic: AbortController | undefined
    const off = watch(root.current, () => { if (!automatic) automatic = render(true) }, () => {
      if (!automatic) return
      automatic.abort()
      if (pending.current === automatic) { pending.current = null; setBusy(false) }
      automatic = undefined
    })
    return () => { off(); automatic?.abort() }
  }, [prefs.auto, prefs.delay, manual, source, url, error])
  useEffect(() => {
    if (!notice) return
    const timeout = setTimeout(() => setNotice(''), 2000)
    return () => clearTimeout(timeout)
  }, [notice])
  const show = !!url && !source
  useEffect(() => {
    const node = root.current
    if (!show || !node || busy || error) return
    let visible = false
    const update = () => {
      if (visible && node.isConnected && darkMode(node) !== drawnDark.current) render(size !== undefined)
    }
    const watchTheme = subscribeTheme(update)
    const io = new IntersectionObserver(entries => { visible = entries.some(entry => entry.isIntersecting); update() })
    io.observe(node)
    return () => { io.disconnect(); watchTheme() }
  }, [show, busy, error, url, size])
  return <div className="dtw-graph" ref={root} data-graph-theme={show ? drawnDark.current ? 'dark' : 'light' : undefined}>
    <div className="dtw-graph-tools"><strong>Mermaid</strong>
      <span role="status">{notice || error || (busy ? '渲染中…' : manual && prefs.auto && !url ? '复杂图表，点击渲染' : '')}</span>
      <button type="button" disabled={busy} onClick={() => url ? setSource(!source) : render(false)}>{show ? '查看源码' : error ? '重新渲染' : url ? '查看图表' : '渲染图表'}</button>
      {show && <><button type="button" onClick={() => void writeSessionClipboard(code).then(ok => setNotice(ok ? '已复制' : '复制失败'))}>复制源码</button>
        <button type="button" onClick={() => { try { if (image.current) saveImage(image.current) } catch { setNotice('导出失败') } }}>下载 PNG</button>
        <button type="button" onClick={() => dialog.current?.showModal()}>放大</button></>}
    </div>
    <div className="dtw-graph-source" hidden={show}>{children}</div>
    {show && <><img ref={image} src={url} alt="Mermaid 图表" style={{ height: size }} onError={() => { setError('图表无法显示'); setUrl('') }} />
      <dialog ref={dialog} aria-label="放大图表" onClick={event => { if (event.target === event.currentTarget) dialog.current?.close() }}>
        <button type="button" onClick={() => dialog.current?.close()}>关闭</button><img src={url} alt="Mermaid 图表大图" />
      </dialog></>}
  </div>
}

// 文档预览无围栏槽位。只响应预览区中新出现的代码块，不观察或遍历聊天消息树。
function installDocumentGraphs() {
  const selector = '[data-document-markdown] .md-code-block'
  const mounted = new Map<Element, () => void>()
  let sweep: ReturnType<typeof setInterval> | undefined
  function attach(block: Element) {
    if (mounted.has(block) || !block.matches(selector) || block.closest('.dtw-graph')) return
    const pre = block.querySelector('pre')
    if (!pre) return
    const label = block.querySelector('[class*="_infostring"],[class*="_language"]')?.textContent?.trim().toLowerCase()
    if (label && /^[\w.+#-]+$/.test(label) && !['mermaid','code','text','plaintext'].includes(label)) return
    const node = document.createElement('div')
    node.className = 'dtw-doc-graph'
    let root: ReturnType<typeof createRoot> | undefined
    let timeout: ReturnType<typeof setTimeout>
    const update = () => {
      clearTimeout(timeout)
      timeout = setTimeout(() => {
        if (!block.isConnected) return
        const code = pre.textContent ?? ''
        if (!code.trim() || (label !== 'mermaid' && !/^\s*(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|journey|gantt|pie|gitGraph|mindmap|timeline|quadrantChart|xychart-beta|block-beta|architecture-beta)\b/.test(code))) {
          root?.render(null); return
        }
        if (!root) { block.before(node); root = createRoot(node) }
        root.render(<MermaidFence code={code} />)
      }, 180)
    }
    const changes = new MutationObserver(update)
    changes.observe(pre, { childList: true, characterData: true, subtree: true })
    mounted.set(block, () => { clearTimeout(timeout); changes.disconnect(); root?.unmount(); node.remove(); mounted.delete(block) })
    update()
    sweep ??= setInterval(() => {
      for (const [el, dispose] of mounted) if (!el.isConnected || !el.matches(selector)) dispose()
      if (!mounted.size) { clearInterval(sweep); sweep = undefined }
    }, 2000)
  }
  const start = (event: AnimationEvent) => {
    if (event.animationName === 'dtw-document-code' && event.target instanceof Element) attach(event.target)
  }
  document.addEventListener('animationstart', start, true)
  document.querySelectorAll(selector).forEach(attach)
  return () => {
    document.removeEventListener('animationstart', start, true)
    clearInterval(sweep)
    mounted.forEach(dispose => dispose())
  }
}

export function installDiagrams(slots: any, rpc: RemoteFace) {
  const slot = 'conversation.chat.markdown.fence'
  engine = new DiagramEngine(rpc)
  const dispose = slots.inject(slot, () => slots.register({ name: slot, key: 'mermaid', id: 'dtw-mermaid-fence' }, MermaidFence))
  const documents = installDocumentGraphs()
  return () => { dispose?.(); documents(); stopWatching(); engine?.dispose(); engine = undefined }
}
