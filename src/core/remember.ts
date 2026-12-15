// What was playing, kept from one run of the app to the next. Spotify's page needs several seconds
// after a start before it can say what is playing; until then the app shows what it showed last, paused
// where it was. Almost always that is what Spotify then says too.

import { positionAt, type PlayerState, type Track } from './protocol'

/** No more of the queue is kept than a window shows at first. */
const QUEUE_KEPT = 30

/**
 * What to keep of `state`, as of `now`: the track and where it was, what comes after it, and how the
 * player was set. Null if there is nothing worth showing again, as while the DJ talks.
 */
export function toRemember(state: PlayerState, now: number): PlayerState | null {
  if (!state.track || state.djSpeaking || !state.track.uri.startsWith('spotify:track:')) return null
  return {
    ...state,
    isPlaying: false,
    positionMs: Math.round(positionAt(state, now)),
    at: now,
    queue: state.queue.slice(0, QUEUE_KEPT),
    // Which devices there are and which of them plays is news only Spotify has.
    activeHere: true,
    activeDevice: null,
    devices: []
  }
}

const isTrack = (value: unknown): value is Track => {
  const track = value as Track | null
  return !!track && typeof track === 'object' && typeof track.uri === 'string' && typeof track.name === 'string' && typeof track.artists === 'string' && typeof track.durationMs === 'number'
}

/**
 * The state to show at a start from what was kept, as of `now`; null if what was kept is not a state.
 * It is paused, whatever it was when it was kept: nothing is playing yet.
 */
export function fromRemembered(kept: unknown, now: number): PlayerState | null {
  const state = kept as PlayerState | null
  if (!state || typeof state !== 'object' || !isTrack(state.track) || !Array.isArray(state.queue)) return null
  return {
    track: state.track,
    isPlaying: false,
    positionMs: Math.min(Math.max(Number(state.positionMs) || 0, 0), state.track.durationMs),
    at: now,
    shuffle: state.shuffle === true,
    repeat: state.repeat === 'context' || state.repeat === 'track' ? state.repeat : 'off',
    volume: typeof state.volume === 'number' ? state.volume : null,
    queue: state.queue.filter(isTrack),
    contextUri: typeof state.contextUri === 'string' ? state.contextUri : null,
    djSpeaking: false,
    activeHere: true,
    activeDevice: null,
    devices: []
  }
}
