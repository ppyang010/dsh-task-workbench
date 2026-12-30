import { splitTitle, types, withType, type SessionType } from '../../shared/session-number.ts'

export function TypeFilter({value, change}: {value: string; change(value: string): void}) {
  return <select aria-label="筛选会话类型" value={value} onChange={e => change(e.target.value)}><option value="">全部类型</option>{types.map(t => <option key={t}>{t}</option>)}<option>未分类</option></select>
}
export function TitleType({title, change, disabled}: {title: string; change(value: string): void; disabled: boolean}) {
  return <select aria-label="建议分类" value={splitTitle(title).type ?? ''} disabled={disabled} onChange={e => change(withType(title, e.target.value as SessionType || undefined))}>
    <option value="">无分类</option>{types.map(t => <option key={t}>{t}</option>)}
  </select>
}
