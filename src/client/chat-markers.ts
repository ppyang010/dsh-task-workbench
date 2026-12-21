import { chatMarkersSchema, defaultMarkers, type BoardControllerFace, type ChatMarkers } from '../shared/model.ts'
import { railRows, userRows } from './chat-avatars.ts'
import { lineClearance, turnLabelWidth, watchTurnLabels } from './turn-labels.ts'

export function markerCss(value: ChatMarkers): string {
  const parsed = chatMarkersSchema.safeParse(value)
  if (!parsed.success) return ''
  const { lines, ai, user, width, dividers, numbers, sideNumbers = true } = parsed.data
  const bubble = `${userRows} :is([data-message-bubble],[data-message-attachments]:last-child)`
  // 追问属于当前轮。只给发起新一轮的消息加横线，直接沿用宿主编号，避免翻页后重新计数。
  const turn = '[data-chat-turn]:not([data-chat-turn=""])'
  const start = `${userRows}[data-chat-flow-kind="user"]${turn}`
  const rules: string[] = []
  const gutter = sideNumbers ? `${turnLabelWidth}px` : '0px'
  // 原生行距随过程折叠、工具调用、追问而变。在行上取值，传给伪元素填满上方间隙。
  // 各段用平头衔接，追问只在右侧另画金线。新提问、轮末操作栏不参与连接。
  if (lines) rules.push(`
${bubble}{position:relative}
${railRows}{
  --dtw-gap:var(--dsh-chat-flow-gap, 0px);
  --dtw-rail-x:calc(var(--dtw-avatar-size, -5px) + 5px + ${gutter});
  position:relative;box-sizing:border-box;padding-left:calc(var(--dtw-rail-x) + ${width + (sideNumbers ? 12 : 7)}px)
}
${railRows}::after,${bubble}::after{content:"";position:absolute;pointer-events:none;user-select:none;width:${width}px;top:0;bottom:0}
${railRows}::after{left:var(--dtw-rail-x);top:calc(-1 * var(--dtw-gap));background:${ai}}
${bubble}::after{right:0;border-radius:99px;background:${user}}
body[data-ds-dark-theme] ${railRows}::after,body[data-ds-dark-theme] ${bubble}::after{opacity:.78}`)
  if (lines && sideNumbers) {
    // 整串文字顺时针侧排。右侧借用气泡上下内边距，左侧扩大命中区域但不挤占正文。
    const question = `${userRows}${turn}`
    const right = `${question} [data-message-bubble]::before`
    const left = '[data-dtw-turn-labels] button[data-dtw-turn]'
    rules.push(`
${question}{--dtw-turn:"#" attr(data-chat-turn);--dtw-gutter:${gutter};box-sizing:border-box}
${question}{padding-right:calc(var(--dtw-avatar-size, -9px) + ${14 + lineClearance}px + var(--dtw-gutter))}
[data-dtw-turn-labels]{position:relative;flex:none;height:0;pointer-events:none;user-select:none;overflow-anchor:none;z-index:1;--dtw-gutter:${gutter}}
[data-dtw-turn-labels] > div{position:absolute;width:var(--dtw-gutter)}
${left},${right}{
  position:sticky;top:12px;user-select:none;
  writing-mode:vertical-rl;text-orientation:sideways;direction:ltr;text-align:center;
  width:var(--dtw-gutter);height:max-content;white-space:nowrap;font:600 11px/12px ui-monospace,Menlo,monospace;
  font-variant-numeric:tabular-nums;color:color-mix(in srgb,var(--dtw-ink) 48%,var(--dsw-alias-label-primary,currentColor))
}
${left}{--dtw-ink:${ai};display:block;min-height:24px;border:0;padding:0;margin:0;background:transparent;pointer-events:auto;cursor:pointer}
${left}::before{content:"#" attr(data-dtw-turn)}
${left}::after{content:"";position:absolute;inset:0 -4px 0 -8px}
${left}:is(:hover,:focus-visible){text-decoration:underline;text-underline-offset:3px}
${left}:disabled{pointer-events:none}
${question} [data-message-bubble]::after{right:-5px}
${right}{content:var(--dtw-turn) / "";pointer-events:auto;cursor:context-menu;--dtw-ink:${user};float:right;min-height:38px;margin:-8px calc(-1 * var(--dtw-gutter) - ${21 + lineClearance}px) -8px 0}`)
  }
  if (dividers) {
    const gap = numbers ? 36 : 24
    const stroke = 'linear-gradient(var(--dtw-divider),var(--dtw-divider))'
    const length = numbers ? 'max(0px, calc(50% - 4.8em))' : '50%'
    rules.push(`
${start}{position:relative;padding-top:${gap}px}
${start}::before{top:${gap}px}
${start}::after{
  content:${numbers ? '"第 " attr(data-chat-turn) " 轮" / ""' : '""'};
  position:absolute;inset:0 0 auto;height:${gap - 8}px;display:grid;place-items:center;
  pointer-events:none;user-select:none;font-size:12px;font-weight:500;line-height:1.2;font-variant-numeric:tabular-nums;
  color:var(--dsw-alias-label-secondary,GrayText);--dtw-divider:color-mix(in srgb,currentColor 28%,transparent);
  background:${stroke} left center/${length} 1px no-repeat,${stroke} right center/${length} 1px no-repeat
}`)
  }
  return rules.join('\n')
}

export function installChatMarkers(controller: Pick<BoardControllerFace, 'getSnapshot' | 'subscribe'>, doc: Document = document) {
  const sheet = doc.createElement('style')
  sheet.dataset.dtwChatMarkers = ''
  doc.head.append(sheet)
  let previous = ''
  let releaseLabels: (() => void) | undefined
  const update = () => {
    const next = controller.getSnapshot().board.settings.chatMarkers ?? defaultMarkers
    const key = JSON.stringify(next)
    if (key === previous) return
    previous = key
    sheet.textContent = markerCss(next)
    if (next.lines && next.sideNumbers !== false && sheet.textContent && doc.defaultView) {
      releaseLabels ??= watchTurnLabels(doc)
    } else {
      releaseLabels?.()
      releaseLabels = undefined
    }
  }
  const stop = controller.subscribe(update)
  update()
  return () => { stop(); releaseLabels?.(); sheet.remove() }
}
