import { useEffect, useId, useRef, type ReactNode } from 'react'
import { Icon } from './Icons.js'

export function Dialog({ title, heading, description, children, onClose, busy, drawer = false, className = '' }: { title: string; heading?: ReactNode; description: string; children: ReactNode; onClose: () => void; busy: boolean; drawer?: boolean; className?: string }) {
  const id = useId()
  const dialog = useRef<HTMLElement>(null)
  const close = useRef(onClose)
  close.current = onClose

  useEffect(() => {
    const element = dialog.current
    if (!element) return
    const document = element.ownerDocument
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const scope = element.closest<HTMLElement>('.dtw-root')
    const background = scope?.querySelector<HTMLElement>('.dtw-main')
    const wasInert = background?.inert ?? false
    if (background) background.inert = true
    const focusable = () => [...element.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex="0"]')].filter(item => item.getClientRects().length > 0)
    const focusFirst = () => (focusable()[0] ?? element).focus()
    const initial = element.querySelector<HTMLElement>('[data-dtw-initial-focus]:not(:disabled)')
    if (initial) initial.focus(); else focusFirst()
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close.current()
      }
      if (event.key !== 'Tab') return
      const items = focusable()
      const first = items[0]
      const last = items[items.length - 1]
      if (!first || !last) { event.preventDefault(); element.focus(); return }
      if (!element.contains(document.activeElement)) { event.preventDefault(); (event.shiftKey ? last : first).focus() }
      else if (event.shiftKey && (document.activeElement === first || document.activeElement === element)) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    const focusin = (event: FocusEvent) => { if (event.target instanceof Node && !element.contains(event.target)) focusFirst() }
    document.addEventListener('keydown', keydown, true)
    document.addEventListener('focusin', focusin)
    return () => {
      document.removeEventListener('keydown', keydown, true)
      document.removeEventListener('focusin', focusin)
      if (background) background.inert = wasInert
      if (previous?.isConnected) previous.focus({ preventScroll: true }); else scope?.focus({ preventScroll: true })
    }
  }, [])

  return <div className={`dtw-overlay${drawer ? ' dtw-drawer-overlay' : ''}`} onClick={event => { if (event.target === event.currentTarget && !busy) onClose() }}>
    <section ref={dialog} className={`dtw-dialog ${className}`} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`} tabIndex={-1}>
      <header className="dtw-dialog-head">
        <div><h2 id={`${id}-title`}>{heading ?? title}</h2><p id={`${id}-description`}>{description}</p></div>
        <button type="button" className="dtw-icon-button" onClick={onClose} disabled={busy} aria-label={`关闭${title}`}><Icon name="close" /></button>
      </header>
      {children}
    </section>
  </div>
}
