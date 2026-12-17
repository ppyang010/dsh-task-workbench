import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from './Icons.js'

export function BoardActionsMenu({ children }: { children: (close: () => void) => ReactNode }) {
  const details = useRef<HTMLDetailsElement>(null)
  const trigger = useRef<HTMLElement>(null)
  const [open, setOpen] = useState(false)
  const close = () => {
    if (details.current) details.current.open = false
    trigger.current?.focus()
  }

  useEffect(() => {
    const element = details.current
    if (!open || !element) return
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !element.contains(event.target)) element.open = false
    }
    element.ownerDocument.addEventListener('pointerdown', dismiss)
    return () => element.ownerDocument.removeEventListener('pointerdown', dismiss)
  }, [open])

  return <details ref={details} className="dtw-board-more" onToggle={event => setOpen(event.currentTarget.open)}
    onKeyDown={event => {
      if (event.key === 'Escape' && event.currentTarget.open) {
        event.preventDefault()
        event.stopPropagation()
        close()
      }
    }}>
    <summary ref={trigger} className="dtw-button" aria-label="更多看板操作" title="更多看板操作"><Icon name="more" /></summary>
    <div className="dtw-board-more-panel">{children(close)}</div>
  </details>
}
