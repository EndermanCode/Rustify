// A horizontal slider that stays glued to the pointer: used for the playback position and the volume.

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type WheelEvent } from 'react'

interface Props {
  /** 0..1 */
  value: number
  label: string
  valueText(value: number): string
  /** Called once the user lets go (or presses a key). */
  onCommit(value: number): void
  /** Called continuously while dragging, for values that should apply live. */
  onDrag?(value: number): void
  /** Keyboard and wheel step, 0..1. */
  step: number
  className?: string
  /** Shows the value in a bubble above the pointer while dragging or hovering. */
  bubble?: boolean
  /** Lets the fill glide between the regular updates of a running value. */
  live?: boolean
  wheel?: boolean
}

const clamp = (v: number): number => Math.min(1, Math.max(0, v))
/** How long a chosen value is shown before the real one is trusted again. */
const HOLD_MS = 1600

export function Slider({ value, label, valueText, onCommit, onDrag, step, className, bubble, live, wheel }: Props) {
  const [draft, setDraft] = useState<number | null>(null)
  const [dragging, setDragging] = useState(false)
  const [hover, setHover] = useState<number | null>(null)
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(hold.current), [])

  // Let go of the chosen value once the real one has caught up.
  useEffect(() => {
    if (draft !== null && !dragging && Math.abs(value - draft) < 0.012) setDraft(null)
  }, [value, draft, dragging])

  const shown = clamp(draft ?? value)
  const ratioOf = (e: PointerEvent<HTMLDivElement>): number => {
    const rect = e.currentTarget.getBoundingClientRect()
    return clamp((e.clientX - rect.left) / rect.width)
  }
  const commit = (v: number): void => {
    setDraft(v)
    onCommit(v)
    clearTimeout(hold.current)
    hold.current = setTimeout(() => setDraft(null), HOLD_MS)
  }

  const onPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    clearTimeout(hold.current)
    setDragging(true)
    const v = ratioOf(e)
    setDraft(v)
    onDrag?.(v)
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>): void => {
    const v = ratioOf(e)
    setHover(v)
    if (!dragging) return
    setDraft(v)
    onDrag?.(v)
  }
  const onPointerUp = (e: PointerEvent<HTMLDivElement>): void => {
    if (!dragging) return
    setDragging(false)
    commit(ratioOf(e))
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const delta = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? step : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -step : 0
    if (delta === 0 && e.key !== 'Home' && e.key !== 'End') return
    e.preventDefault()
    e.stopPropagation()
    commit(e.key === 'Home' ? 0 : e.key === 'End' ? 1 : clamp(shown + delta))
  }
  const onWheel = (e: WheelEvent<HTMLDivElement>): void => {
    // Turned sideways it says nothing about louder or quieter.
    if (wheel && e.deltaY !== 0) commit(clamp(shown + (e.deltaY < 0 ? step : -step)))
  }

  const bubbleAt = dragging ? shown : hover
  return (
    <div
      className={`slider${className ? ' ' + className : ''}${dragging ? ' is-dragging' : ''}${live && draft === null ? ' is-live' : ''}`}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(shown * 100)}
      aria-valuetext={valueText(shown)}
      style={{ '--value': shown } as CSSProperties}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        setDragging(false)
        setDraft(null)
      }}
      onPointerLeave={() => setHover(null)}
      onKeyDown={onKeyDown}
      onWheel={onWheel}
    >
      <div className="slider-track">
        <div className="slider-fill" />
      </div>
      <span className="slider-thumb" />
      {bubble && bubbleAt !== null && (
        <span className="slider-bubble" style={{ left: `${bubbleAt * 100}%` }}>
          {valueText(bubbleAt)}
        </span>
      )}
    </div>
  )
}
