import { useEffect, useState } from 'react'
import type { FocusPolicy } from './board-helpers.js'

// 只记录本机的工作区展示偏好，不保存标题、卡片或对话内容。
const prefix = 'dtw.focus.groups.v1.'
function focusKey(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const parts = JSON.parse(value)
    return Array.isArray(parts) && parts.length === 3 && parts[0] === 'focus' && parts[1] === 'home' && typeof parts[2] === 'string'
  } catch { return false }
}

export const policyLabels = { smart: '最近活跃 · 5 条', preview: '手动排序 · 5 条', '3': '近 3 天', '7': '近 7 天', '30': '近 30 天', collapsed: '默认收起' } as const
export function useFocusPolicies() {
  const key = prefix + 'policies'
  const [policies, setPolicies] = useState(() => {
    const result = new Map<string, FocusPolicy>()
    try {
      const stored = JSON.parse(localStorage.getItem(key) ?? '[]')
      if (Array.isArray(stored)) for (const pair of stored) {
        if (Array.isArray(pair) && focusKey(pair[0]) && typeof pair[1] === 'string' && Object.hasOwn(policyLabels, pair[1])) result.set(pair[0], pair[1] as FocusPolicy)
      }
    } catch { /* 使用默认预览。 */ }
    return result
  })
  const [warning, setWarning] = useState(false)
  const change = (group: string, policy: FocusPolicy) => {
    const next = new Map(policies)
    if (policy === 'smart') next.delete(group)
    else next.set(group, policy)
    setPolicies(next)
    try { localStorage.setItem(key, JSON.stringify([...next])); setWarning(false) } catch { setWarning(true) }
  }
  return { policies, change, warning }
}

export function useFocusGroups(kind: 'collapsed' | 'full', policies?: Map<string, FocusPolicy>) {
  const key = prefix + kind
  const [groups, setGroups] = useState(() => {
    const initial = new Set<string>()
    if (kind === 'collapsed') policies?.forEach((mode, group) => { if (mode === 'collapsed') initial.add(group) })
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
      if (Array.isArray(stored)) stored.filter(focusKey).forEach(value => initial.add(value))
    } catch { /* 无法使用本机存储时保留当前面板内的操作。 */ }
    return initial
  })
  useEffect(() => {
    try {
      const serialized = JSON.stringify([...groups].filter(focusKey))
      if (serialized !== (localStorage.getItem(key) ?? '[]')) localStorage.setItem(key, serialized)
    } catch { /* 存储受限时仍可切换分组。 */ }
  }, [groups, key])
  return [groups, setGroups] as const
}
