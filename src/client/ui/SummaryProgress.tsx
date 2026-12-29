import type { SummaryTask } from '../../shared/summary-tasks.ts'

export function summaryProgress(task: SummaryTask | undefined, starting: boolean, error?: string) {
  if (starting) return { label: '正在提交…', active: true }
  if (error) return { label: '提交失败', error }
  if (!task) return
  switch (task.status) {
    case 'running': return { label: '生成摘要中', active: true }
    case 'completing': return { label: '保存并归档中', active: true }
    case 'failed': return { label: '摘要生成失败', error: task.error }
    case 'ready': return task.completionError ? { label: '自动完成失败', error: task.completionError } : { label: '草稿待确认' }
    case 'completed': return { label: '已保存并归档' }
  }
}

export function SummaryProgress({ value, view }: { value: NonNullable<ReturnType<typeof summaryProgress>>; view(): void }) {
  return <button type="button" className="dtw-summary-progress" data-active={value.active} data-error={!!value.error}
    title={value.error || '查看随记摘要任务'} aria-label={`${value.label}，查看任务`} onClick={event => { event.stopPropagation(); view() }}>
    <i aria-hidden="true" /><span role="status">{value.label}</span>
  </button>
}
