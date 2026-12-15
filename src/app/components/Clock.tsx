import { useEffect, useState } from 'react'
import { useSettings } from '../settings'
import { everyVisible } from '../visible'

const date = new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long' })
const two = (n: number): string => String(n).padStart(2, '0')

/** Two digits; one that changes is a new element, so it rolls in instead of switching. */
function Digits({ value, className }: { value: number; className?: string }) {
  const text = two(value)
  return (
    <span className={className}>
      <span key={`a${text[0]}`} className="clock-digit">
        {text[0]}
      </span>
      <span key={`b${text[1]}`} className="clock-digit">
        {text[1]}
      </span>
    </span>
  )
}

/** The clock of the Now Playing view. `preview` is the small copy shown in the settings. */
export function Clock({ preview }: { preview?: boolean }) {
  const { clockStyle, clockSize, clockSeconds, clockDate } = useSettings()
  const [now, setNow] = useState(() => new Date())
  // Follows the seconds only while the window is drawn. Asked four times a second, so that it never
  // shows a second late; it is drawn again only when what it shows changed.
  useEffect(
    () =>
      everyVisible(250, () =>
        setNow((was) => {
          const now = new Date()
          return Math.floor(now.getTime() / 1000) === Math.floor(was.getTime() / 1000) ? was : now
        })
      ),
    []
  )

  return (
    <div className={`clock clock-${clockStyle} clock-size-${preview ? 'preview' : clockSize}`}>
      <time className="clock-time" dateTime={now.toISOString()}>
        <Digits value={now.getHours()} />
        <span className="clock-colon">:</span>
        <Digits value={now.getMinutes()} />
        {clockSeconds && <Digits className="clock-seconds" value={now.getSeconds()} />}
      </time>
      {clockDate && <span className="clock-date">{date.format(now)}</span>}
    </div>
  )
}
