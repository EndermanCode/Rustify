export interface LyricLine {
  /** Start time in milliseconds. */
  t: number
  text: string
}

const STAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/y

/** Parses LRC text. Lines without a timestamp (metadata tags, blanks) are dropped. */
export function parseLrc(lrc: string): LyricLine[] {
  const lines: LyricLine[] = []
  for (const raw of lrc.split(/\r?\n/)) {
    const stamps: number[] = []
    let end = 0
    STAMP.lastIndex = 0
    for (let m = STAMP.exec(raw); m; m = STAMP.exec(raw)) {
      const fraction = m[3] ? Number(`0.${m[3]}`) : 0
      stamps.push(Math.round((Number(m[1]) * 60 + Number(m[2]) + fraction) * 1000))
      end = STAMP.lastIndex
    }
    const text = raw.slice(end).trim()
    // A line can carry several timestamps when it repeats (e.g. a chorus).
    for (const t of stamps) lines.push({ t, text })
  }
  return lines.sort((a, b) => a.t - b.t)
}

/** Index of the line being sung at `ms`, or -1 before the first line. */
export function activeIndex(lines: LyricLine[], ms: number): number {
  let lo = 0
  let hi = lines.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (lines[mid].t <= ms) {
      found = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return found
}
