/** 优先在按钮上下完整展示；上下均不够时移到侧面，仍以整个视口为限。 */
export function cardMenuPosition(trigger: Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right'>, width: number, height: number, viewportWidth: number, viewportHeight: number) {
  const edge = 8, gap = 5
  const maxHeight = Math.max(0, viewportHeight - 2 * edge)
  const h = Math.min(maxHeight, height)
  const clamp = (value: number, end: number) => Math.max(edge, Math.min(value, end - edge))
  let left = trigger.right - width
  let top = trigger.bottom + gap
  if (top + h > viewportHeight - edge) {
    top = trigger.top - gap - h
    if (top < edge) {
      if (trigger.left - gap - width >= edge) left = trigger.left - gap - width
      else if (trigger.right + gap + width <= viewportWidth - edge) left = trigger.right + gap
      top = (trigger.top + trigger.bottom - h) / 2
    }
  }
  return { left: clamp(left, viewportWidth - width), top: clamp(top, viewportHeight - h), maxHeight }
}

export function positionCardMenu(panel: HTMLElement, anchor: HTMLElement, close: () => void) {
  const scroller = anchor.closest('.dtw-column-body')
  const place = () => {
    if (!panel.matches(':popover-open')) return
    const rect = anchor.getBoundingClientRect()
    const bounds = scroller?.getBoundingClientRect()
    // 列边界仅判断按钮是否已滚出视野，不限制浮层的尺寸。
    if (!rect.width || rect.bottom <= Math.max(0, bounds?.top ?? 0) || rect.top >= Math.min(innerHeight, bounds?.bottom ?? innerHeight)) {
      close(); return
    }
    const pos = cardMenuPosition(rect, panel.offsetWidth, panel.scrollHeight + panel.offsetHeight - panel.clientHeight, innerWidth, innerHeight)
    panel.style.maxHeight = `${pos.maxHeight}px`
    panel.style.left = `${pos.left}px`
    panel.style.top = `${pos.top}px`
  }
  panel.popover = 'manual'
  panel.showPopover()
  panel.scrollTop = 0
  place()
  const resize = new ResizeObserver(place)
  resize.observe(panel)
  resize.observe(anchor)
  if (scroller) resize.observe(scroller)
  const scroll = (event: Event) => { if (event.target !== panel) place() }
  window.addEventListener('resize', place)
  window.addEventListener('scroll', scroll, true)
  return () => {
    resize.disconnect()
    window.removeEventListener('resize', place)
    window.removeEventListener('scroll', scroll, true)
    if (panel.matches(':popover-open')) panel.hidePopover()
  }
}
