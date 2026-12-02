// Whether a playback state is worth telling the UI about, given the one it was told last.

import type { PlayerState } from './protocol'

/** What the UI was last told, as far as it matters for the next time. */
export interface Told {
  /** Everything about the state but the position and its time. */
  key: string
  positionMs: number
  at: number
  isPlaying: boolean
}

/** The UI's idea of the position and the real one may be this far apart before it is corrected. */
const DRIFT_MS = 300
/** The state is told at least this often, changed or not, to be sure. */
const AT_LEAST_EVERY_MS = 10_000

/**
 * What to remember of `state` if the UI should be told of it, null if it would be no news. The position
 * moves on by itself while a track plays, and the UI works it out from the last state it was told; that
 * alone is no news, unless the two have drifted apart, as after a stall or a seek.
 */
export function news(told: Told | null, state: PlayerState): Told | null {
  const key = JSON.stringify({ ...state, positionMs: 0, at: 0 })
  if (told && told.key === key && state.at - told.at < AT_LEAST_EVERY_MS) {
    const expected = told.positionMs + (told.isPlaying ? state.at - told.at : 0)
    if (Math.abs(state.positionMs - expected) < DRIFT_MS) return null
  }
  return { key, positionMs: state.positionMs, at: state.at, isPlaying: state.isPlaying }
}
