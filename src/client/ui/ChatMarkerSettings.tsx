import { useState } from 'react'
import { defaultMarkers, type ChatMarkers } from '../../shared/model.ts'

export function ChatMarkerSettings({ value = defaultMarkers, disabled, save }: {
  value?: ChatMarkers; disabled: boolean; save(next: ChatMarkers): Promise<boolean>
}) {
  const [error, setError] = useState(false)
  const [colors, setColors] = useState<Partial<Pick<ChatMarkers, 'ai' | 'user'>>>({})
  async function update(patch: Partial<ChatMarkers>) {
    const saved = await save({ ...value, ...patch })
    setError(!saved)
    if (saved && (patch.ai || patch.user)) setColors({})
  }
  const toggle = (key: 'lines' | 'dividers', label: string) => <div className="dtw-auto">
    <strong>{label}</strong>
    <button type="button" className="dtw-switch" role="switch" aria-label={label} aria-checked={value[key]} disabled={disabled}
      onClick={() => void update({ [key]: !value[key] })}><span /></button>
  </div>
  return <section className="dtw-markers">
    {toggle('lines', '消息竖线')}
    {value.lines && <div className="dtw-avatar-options">
      {(['ai', 'user'] as const).map(key => <label key={key}>{key === 'ai' ? 'AI 左侧' : '用户右侧'}
        <input type="color" aria-label={key === 'ai' ? 'AI 竖线颜色' : '用户竖线颜色'} disabled={disabled} value={colors[key] ?? value[key]}
          onChange={event => setColors({ ...colors, [key]: event.target.value })} />
      </label>)}
      <label>宽度<select aria-label="竖线宽度" disabled={disabled} value={value.width} onChange={event => void update({ width: Number(event.target.value) })}>
        {[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n} px</option>)}
      </select></label>
      {Object.keys(colors).length > 0 && <button type="button" className="dtw-button" disabled={disabled} onClick={() => void update(colors)}>保存颜色</button>}
      <button type="button" className="dtw-button" disabled={disabled} onClick={() => void update({ ai: defaultMarkers.ai, user: defaultMarkers.user, width: defaultMarkers.width })}>恢复默认竖线</button>
    </div>}
    {value.lines && <label><input type="checkbox" checked={value.sideNumbers ?? true} disabled={disabled} onChange={() => void update({ sideNumbers: !(value.sideNumbers ?? true) })} />竖线旁显示跟随滚动的轮次编号</label>}
    {toggle('dividers', '轮次分隔线')}
    {value.dividers && <label><input type="checkbox" checked={value.numbers} disabled={disabled} onChange={() => void update({ numbers: !value.numbers })} />显示轮次编号</label>}
    {error && <p role="alert">保存失败，请重试。</p>}
  </section>
}
