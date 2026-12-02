// A row of options of which one is chosen, with one highlight that glides to it.

import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'

interface Props<T extends string> {
  label: string
  value: T
  options: readonly (readonly [T, string])[]
  onChange(value: T): void
  /** Rounded all the way, for where it stands by itself rather than in a row of settings. */
  pill?: boolean
}

export function Segmented<T extends string>({ label, value, options, onChange, pill }: Props<T>) {
  const group = useRef<HTMLDivElement>(null)
  const [thumb, setThumb] = useState<CSSProperties | null>(null)
  // One highlight that glides to the chosen option, rather than one switching off and another on.
  useLayoutEffect(() => {
    const el = group.current?.querySelector<HTMLElement>('[aria-checked="true"]')
    setThumb(el ? { width: el.offsetWidth, transform: `translateX(${el.offsetLeft}px)` } : null)
  }, [value, options])

  return (
    <div ref={group} className={`segmented${pill ? ' is-pill' : ''}`} role="radiogroup" aria-label={label}>
      {thumb && <span className="segmented-thumb" style={thumb} aria-hidden="true" />}
      {options.map(([key, text]) => (
        <button key={key} type="button" role="radio" aria-checked={key === value} onClick={() => onChange(key)}>
          {text}
        </button>
      ))}
    </div>
  )
}
