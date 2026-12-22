import { locate, readingAtFrame, viewport, type Place } from './outline-navigation.ts'
import { RPC_NAMESPACE } from '../shared/model.ts'

/** 阅读位置只在本机缓存节点标识和偏移，不保存聊天正文。已在底部时沿用原生跟随。 */
export function installReadingMemory(ctx:any) {
  const selection = ctx.get('uiWorkspace').selection
  const positions = new Map<string,Place>()
  const key = 'ppyang010.task-workbench.reading.v1'
  try {
    for (const [id,place] of JSON.parse(localStorage.getItem(key) ?? '[]')) {
      if (typeof id==='string' && Number.isSafeInteger(place?.turn) && place.turn>0 && Number.isFinite(place.offset)) positions.set(id,place)
    }
  } catch { /* 存储不可用时仍可在当前窗口使用 */ }
  let id:string|undefined, pending:AbortController|undefined, timer:ReturnType<typeof setTimeout>|undefined
  function flush() {
    clearTimeout(timer)
    if (!timer) return
    timer = undefined
    try { localStorage.setItem(key,JSON.stringify([...positions].slice(-100))) } catch { /* 保留窗口内位置 */ }
  }
  let frame = 0
  function record(target:HTMLElement,stamp:number) {
    if (pending || !id) return
    const box = viewport(id)
    if (!box || box !== target || box.scrollHeight <= box.clientHeight) return
    const place = readingAtFrame(box,stamp)
    if (!place?.turn) return
    positions.delete(id)
    if (box.scrollHeight-box.clientHeight-box.scrollTop>32) positions.set(id,place)
    if (positions.size>100) positions.delete(positions.keys().next().value!)
    clearTimeout(timer); timer=setTimeout(flush,350)
  }
  const cancel = () => { pending?.abort(); pending=undefined }
  const restore = async (sessionId:string, place:Place, signal:AbortSignal) => {
    for (let i=0;i<50;i++) {
      await new Promise(resolve=>setTimeout(resolve,80))
      signal.throwIfAborted()
      const box = viewport(sessionId)
      if (!box?.querySelector('[data-chat-turn]')) continue
      await new Promise(resolve=>setTimeout(resolve,180))
      signal.throwIfAborted()
      const row = {turn:place.turn,seq:0,prompt:'',response:''}
      await locate(sessionId,row,async ()=>{
        const result = await ctx.get('connection').rpc.call('/api',`${RPC_NAMESPACE}/turnAction`,{args:{request:{sessionId,type:'anchor',turn:place.turn}}},AbortSignal.any([signal,AbortSignal.timeout(15000)]))
        const seq = result?.value?.value
        signal.throwIfAborted()
        if (!Number.isSafeInteger(seq)) throw new Error('原轮次已不可用')
        await ctx.get('sessions').binding(sessionId)?.session.loadThrough(seq)
      },signal,place)
      return
    }
  }
  const change = () => {
    const next = selection.getSnapshot().sessionId
    if (next===id) return
    flush(); cancel(); id=next
    const place = next && positions.get(next)
    if (!place) return
    const job = pending = new AbortController()
    void restore(next,place,job.signal).catch(()=>{}).finally(()=>{if(pending===job) pending=undefined})
  }
  const off = selection.subscribe(change)
  const life = new AbortController()
  const options = {capture:true,signal:life.signal}
  for (const type of ['wheel','pointerdown','keydown','touchstart']) document.addEventListener(type,cancel,options)
  document.addEventListener('scroll',event=>{
    const target = event.target
    if (!pending && !frame && target instanceof HTMLElement && target.hasAttribute('data-conversation-scroll')) {
      frame=requestAnimationFrame(stamp=>{ frame=0; record(target,stamp) })
    }
  },options)
  window.addEventListener('pagehide',flush,options)
  change()
  return ()=>{cancelAnimationFrame(frame); flush(); cancel(); off(); life.abort(); CSS.highlights?.delete('dtw-search-hit')}
}
