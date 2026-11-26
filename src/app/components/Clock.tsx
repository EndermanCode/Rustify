import { useEffect, useState } from 'react'
import { useSettings } from '../settings'

const date = new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long' })
const two = (n: number): string => String(n).padStart(2, '0')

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
        <span>{two(now.getHours())}</span>
        <span className="clock-colon">:</span>
        <span>{two(now.getMinutes())}</span>
        {clockSeconds && <span className="clock-seconds">{two(now.getSeconds())}</span>}
      </time>
      {clockDate && <span className="clock-date">{date.format(now)}</span>}
    </div>
  )
}
