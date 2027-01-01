// What the panels over the dimmed app have in common: the keyboard stays in them while they are open.

import { useEffect, useRef, type RefObject } from 'react'

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled, [hidden]), a[href], [tabindex="0"]'

/**
 * For the element of a panel over the app. Takes the focus into it, keeps Tab from leading out of it to
 * what it covers, and gives the focus back to where it was once the panel is gone.
 */
export function useDialog(): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const panel = ref.current!
    const before = document.activeElement as HTMLElement | null
    panel.focus()

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Tab') return
      const within = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.tabIndex >= 0 && el.offsetParent !== null)
      if (within.length === 0) return e.preventDefault()
      const at = document.activeElement
      const [first, last] = [within[0], within[within.length - 1]]
      // From the last one on to the first, and the other way round. A click may have left the focus nowhere.
      const leaving = !panel.contains(at) || (e.shiftKey ? at === first || at === panel : at === last)
      if (!leaving) return
      e.preventDefault()
      ;(e.shiftKey ? last : first).focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      // The panel takes its time to leave. Whoever has put the cursor somewhere else by then keeps it there.
      const at = document.activeElement
      if (!at || at === document.body || panel.contains(at)) before?.focus?.()
    }
  }, [])
  return ref
}
