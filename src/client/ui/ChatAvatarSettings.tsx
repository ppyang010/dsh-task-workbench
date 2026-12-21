import { useRef, useState } from 'react'
import { defaultAvatars, type ChatAvatars } from '../../shared/model.ts'
import { defaults } from '../chat-avatars.ts'

// 本地居中裁切并重新编码，不保存原图、文件路径或拍摄信息。
async function thumbnail(file: File) {
  if (file.size > 8 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('请选择 8 MB 以内的 PNG、JPG 或 WebP 图片。')
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 128
    const edge = Math.min(bitmap.width, bitmap.height)
    const context = canvas.getContext('2d')
    if (!context || !edge) throw new Error('图片无法读取')
    context.drawImage(bitmap, (bitmap.width - edge) / 2, (bitmap.height - edge) / 2, edge, edge, 0, 0, 128, 128)
    return canvas.toDataURL('image/png')
  } finally { bitmap.close() }
}

function Picker({ side, value, disabled, change }: { side: 'ai' | 'user'; value: ChatAvatars; disabled: boolean; change(file?: File): void }) {
  const input = useRef<HTMLInputElement>(null)
  const label = side === 'ai' ? 'AI' : '用户'
  return <div className="dtw-avatar-picker">
    <img width={value.size} height={value.size} style={{ borderRadius: value.round ? '50%' : '22%' }} src={value[side] ?? defaults[side]} alt={`${label}头像`} />
    <button type="button" disabled={disabled} onClick={() => input.current?.click()}>更换{label}头像</button>
    {value[side] && <button type="button" disabled={disabled} aria-label={`恢复默认${label}头像`} onClick={() => change()}>恢复默认</button>}
    <input type="file" hidden ref={input} accept="image/png,image/jpeg,image/webp" disabled={disabled} aria-label={`选择${label}图片`} onChange={event => {
      const file = event.target.files?.[0]
      event.target.value = ''
      if (file) change(file)
    }} />
  </div>
}

export function ChatAvatarSettings({ value = defaultAvatars, disabled, save }: { value?: ChatAvatars; disabled: boolean; save(next: ChatAvatars): Promise<boolean> }) {
  const [error, setError] = useState('')
  const [converting, setConverting] = useState(false)
  disabled ||= converting
  async function replace(side: 'ai' | 'user', file?: File) {
    setConverting(true)
    try { await update({ [side]: file ? await thumbnail(file) : undefined }) }
    catch (reason) { setError(reason instanceof Error && reason.message.startsWith('请选择') ? reason.message : '无法处理图片，请换一张重试。') }
    finally { setConverting(false) }
  }
  async function update(patch: Partial<ChatAvatars>) {
    setError('')
    if (!await save({ ...value, ...patch })) setError('头像设置保存失败，请重试。')
  }
  return <section className="dtw-avatars">
    <div className="dtw-auto"><strong>聊天头像</strong><button type="button" className="dtw-switch" role="switch" aria-label="显示聊天头像" aria-checked={value.enabled} disabled={disabled} onClick={() => void update({ enabled: !value.enabled })}><span /></button></div>
    {value.enabled && <>
      <p>AI 回复在左，你的消息在右。更换图片时会居中裁成正方形。</p>
      <div className="dtw-avatar-options">
        {(['ai', 'user'] as const).map(side => <Picker key={side} side={side} disabled={disabled} value={value} change={file => void replace(side, file)} />)}
        <label>大小 <select aria-label="头像大小" value={value.size} disabled={disabled} onChange={event => void update({ size: Number(event.target.value) })}>{[24, 28, 32, 36, 40, 48].map(size => <option key={size} value={size}>{size} px</option>)}</select></label>
        <label>形状 <select aria-label="头像形状" value={value.round ? 'round' : 'square'} disabled={disabled} onChange={event => void update({ round: event.target.value === 'round' })}><option value="round">圆形</option><option value="square">圆角方形</option></select></label>
      </div>
    </>}
    {error && <p role="alert">{error}</p>}
  </section>
}
