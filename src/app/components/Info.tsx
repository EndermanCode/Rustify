// A small "i" beside a label. Pressing it shows a sentence or two about what the label stands for,
// so that the sentence does not have to stand there all the time.

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { usePresence } from '../presence'
import { InfoIcon } from './icons'

/** How far the note keeps from the edges of the window, and from the button it belongs to. */
const MARGIN = 12
const GAP = 8
const EXIT_MS = 160

/**
 * @param about what the explanation is about, for those who cannot see where the button stands
 * @param text the explanation
 */
export function Info({ about, text }: { about: string; text: string }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const note = useRef<HTMLDivElement>(null)
  const id = useId()
  // It leaves the way it came, so it stays for the length of its exit.
  const shown = usePresence(open ? text : null, EXIT_MS)
  const [place, setPlace] = useState<CSSProperties>({ visibility: 'hidden' })

  // Placed once it can be measured: under the button, or above it where there is no room below, and
  // within the window. It grows out of the button, so its origin is the corner nearest to it.
  useLayoutEffect(() => {
    if (!open || !button.current || !note.current) return
    const from = button.current.getBoundingClientRect()
    const size = note.current.getBoundingClientRect()
    const below = from.bottom + GAP + size.height + MARGIN <= innerHeight
    const left = Math.min(Math.max(from.left + from.width / 2 - 26, MARGIN), innerWidth - size.width - MARGIN)
    const top = below ? from.bottom + GAP : from.top - GAP - size.height
    setPlace({ left, top, transformOrigin: `${from.left + from.width / 2 - left}px ${below ? '0%' : '100%'}` })
  }, [open, text])

  // Anything that happens elsewhere puts it away: a press outside, Escape, the view behind it moving.
  useEffect(() => {
    if (!open) return
    const close = (): void => setOpen(false)
    const press = (e: PointerEvent): void => {
      if (!button.current?.contains(e.target as Node) && !note.current?.contains(e.target as Node)) close()
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      // Escape puts the note away, and only the note: what it is shown in stays open.
      e.stopPropagation()
      close()
      button.current?.focus()
    }
    window.addEventListener('pointerdown', press, true)
    window.addEventListener('keydown', key, true)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('pointerdown', press, true)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [open])

  return (
    <>
      <button
        ref={button}
        type="button"
        className="info-btn"
        aria-label={`Mehr zu „${about}“`}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        // On the press itself, not on letting go; a click from the keyboard has no press before it.
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.stopPropagation()
          setOpen((was) => !was)
        }}
        onClick={(e) => {
          e.stopPropagation()
          if (e.detail === 0) setOpen((was) => !was)
        }}
      >
        <InfoIcon size={15} />
      </button>
      {shown.value &&
        createPortal(
          <div ref={note} id={id} className="info-note" role="note" data-state={shown.closing ? 'closing' : 'open'} style={place}>
            {shown.value}
          </div>,
          document.body
        )}
    </>
  )
}
