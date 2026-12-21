import { chatAvatarsSchema, defaultAvatars, type BoardControllerFace, type ChatAvatars } from '../shared/model.ts'

// 蓝底机器人和黄底小猫随客户端打包。仅作装饰，不参与消息复制或朗读。
import defaults from './avatar-images.json'
export { defaults }

// 头像与阅读标记共用同一组原生消息边界，跳过工具、思考和隐藏行。
const scope = '[data-conversation-region="chat"] [data-conversation-scroll]'
const row = ':not([hidden],[data-turn-process-hidden],:empty):not(:has(> [data-slot="conversation.chat.node"]:empty))'
export const userRows = `${scope} :is([data-chat-flow-kind="user"],[data-chat-flow-kind="steering"])${row}`
export const answerRows = `${scope} [data-chat-flow-kind="assistant-step"][data-chat-group-part="response"]${row}`
export const railRows = `${scope} [data-chat-flow-kind][data-chat-turn]:not([data-chat-turn=""],[data-chat-flow-kind="user"],[data-chat-flow-kind="turn-trigger"],[data-chat-flow-kind="turn-tail"])${row}`

export function avatarCss(value: ChatAvatars): string {
  const parsed = chatAvatarsSchema.safeParse(value)
  if (!parsed.success || !parsed.data.enabled) return ''
  const { size, round, ai, user } = parsed.data
  // 只为非空消息行留出空间。宿主负责历史加载、折叠及回复状态切换。
  const u = userRows, a = answerRows
  return `${scope}{--dtw-avatar-size:${size}px}
${u},${a}{position:relative;box-sizing:border-box;min-height:${size}px}
${u}{--dtw-avatar-size:${size}px;padding-right:${size + 9}px}
${a}{--dtw-avatar-size:${size}px;padding-left:${size + 9}px}
${u}::before,${a}::before{content:"";position:absolute;top:0;width:${size}px;height:${size}px;border-radius:${round ? '50%' : '22%'};pointer-events:none;user-select:none;background:center/cover no-repeat}
${u}::before{right:0;background-image:url("${user ?? defaults.user}")}
${a}::before{left:0;background-image:url("${ai ?? defaults.ai}")}`
}

export function installChatAvatars(controller: Pick<BoardControllerFace, 'subscribe' | 'getSnapshot'>, doc: Document = document) {
  const sheet = doc.createElement('style')
  sheet.dataset.dtwChatAvatars = ''
  doc.head.append(sheet)
  let last: ChatAvatars | undefined
  const update = () => {
    const next = controller.getSnapshot().board.settings.chatAvatars ?? defaultAvatars
    if (last && last.enabled === next.enabled && last.round === next.round && last.size === next.size && last.user === next.user && last.ai === next.ai) return
    last = { ...next }
    sheet.textContent = avatarCss(next)
  }
  const stop = controller.subscribe(update)
  update()
  return () => { stop(); sheet.remove() }
}
