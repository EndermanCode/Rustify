// For tests only: the filter bank that runs in the desktop shell (src-tauri/loopback/src/dsp.rs), written
// out again here so that tests can start from sound instead of from made-up readings. The two have to
// stay alike; meter.test.ts holds this one to the same expectations as the tests over there.

import type { AudioFrame } from '../stage'

/** Readings per second. */
export const RATE = 50
const SEQ_WRAP = 1 << 20
/** Lower and upper edge of each band in Hz: bass, low mids, mids, highs. */
const BANDS: [number, number][] = [
  [30, 150],
  [150, 600],
  [600, 2500],
  [2500, Infinity]
]

/** A second-order filter that lets everything below or above a frequency pass. */
function biquad(rate: number, freq: number, highPass: boolean): (x: number) => number {
  const w = (2 * Math.PI * Math.min(freq, rate * 0.45)) / rate
  const sin = Math.sin(w)
  const cos = Math.cos(w)
  const alpha = sin / (2 * Math.SQRT1_2)
  const a0 = 1 + alpha
  const b0 = (highPass ? (1 + cos) / 2 : (1 - cos) / 2) / a0
  const b1 = (highPass ? -(1 + cos) : 1 - cos) / a0
  const a1 = (-2 * cos) / a0
  const a2 = (1 - alpha) / a0
  let z1 = 0
  let z2 = 0
  return (x) => {
    const y = b0 * x + z1
    z1 = b1 * x - a1 * y + z2
    z2 = b0 * x - a2 * y
    return y
  }
}

/** The readings the shell would give for this sound: one per fiftieth of a second. */
export function readings(samples: ArrayLike<number>, rate = 48_000): AudioFrame[] {
  const hop = Math.max(1, Math.floor(rate / RATE))
  const filters = BANDS.map(([low, high]) => {
    const first = biquad(rate, low, true)
    const second = Number.isFinite(high) ? biquad(rate, high, false) : null
    return (x: number): number => (second ? second(first(x)) : first(x))
  })
  const out: AudioFrame[] = []
  const sums = [0, 0, 0, 0, 0]
  let filled = 0
  for (let n = 0; n < samples.length; n++) {
    const x = samples[n]
    sums[0] += x * x
    for (let i = 0; i < 4; i++) {
      const y = filters[i](x)
      sums[i + 1] += y * y
    }
    if (++filled < hop) continue
    out.push([out.length % SEQ_WRAP, ...sums.map((sum) => Math.sqrt(sum / hop))])
    sums.fill(0)
    filled = 0
  }
  return out
}
