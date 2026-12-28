import { useEffect, useState } from 'react'
import type { BoardRow } from './board-helpers.js'

export type Layout = 'compact' | 'columns'
export type LayoutPreference = Layout | 'auto'
const storageKey = 'dtw.board.layout.v1'
export const bands = [
  { key: 'waiting', label: '等待回应' }, { key: 'unread', label: '完成未读' },
  { key: 'running', label: '运行中' }, { key: 'manual', label: '手动待处理' },
] as const

/** 入参是等我处理列的原卡和镜像。手动移入的空闲、未知会话也要有位置。 */
export function activitySections(rows: BoardRow[]) {
  return bands.map(band => ({ ...band, rows: rows.filter(row => band.key === 'manual'
    ? row.status === 'idle' || row.status === 'unknown' : row.status === band.key) })).filter(band => band.rows.length)
}

export function suggestedLayout(rows: BoardRow[]): Layout {
  return rows.length > 1 || rows.some(row => row.status !== 'running') ? 'columns' : 'compact'
}

function preference(): LayoutPreference {
  try {
    const value = localStorage.getItem(storageKey)
    if (value === 'columns' || value === 'compact') return value
  } catch { /* 无本机存储时使用自动模式。 */ }
  return 'auto'
}

export function useBoardLayout(rows: BoardRow[], ready: boolean, hold: boolean) {
  const [mode, setMode] = useState(preference)
  const target = suggestedLayout(rows)
  const [stable, setStable] = useState<Layout | null>(ready ? target : null)
  useEffect(() => {
    if (!ready || hold || target === stable) return
    if (!stable) { setStable(target); return }
    // 新任务先在横条中可见；连续空闲一段时间才收回中栏，避免短暂的工具切换造成抖动。
    const timer = setTimeout(() => setStable(target), target === 'columns' ? 650 : 3500)
    return () => clearTimeout(timer)
  }, [target, ready, hold, stable])
  const choose = (next: LayoutPreference) => {
    setMode(next)
    if (next === 'auto' && ready) setStable(target)
    try { localStorage.setItem(storageKey, next) } catch { /* 本次打开期间仍可使用固定布局。 */ }
  }
  return { mode, choose, layout: mode === 'auto' ? stable ?? target : mode }
}

export function activityAction(row: BoardRow) {
  switch (row.status) {
    case 'waiting': return row.session?.waitingLabel === '等待审批' ? '前往审批' : '立即回应'
    case 'unread': return row.session?.completionFailed ? '查看异常' : '查看结果'
    case 'running': return '查看进度'
    default: return '打开对话'
  }
}
