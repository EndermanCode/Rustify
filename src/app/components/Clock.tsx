import { useEffect, useState } from 'react'
import { useSettings } from '../settings'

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
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(t)
  }, [])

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
