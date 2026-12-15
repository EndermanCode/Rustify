import { describe, expect, it } from 'vitest'
import type { PlayerState, Track } from './protocol'
import { fromRemembered, toRemember } from './remember'

const track = (n: number): Track => ({ uri: `spotify:track:${n}`, uid: `u${n}`, name: `Song ${n}`, artists: 'A', album: 'B', cover: 'c', durationMs: 200_000 })
const state = (more: Partial<PlayerState> = {}): PlayerState => ({
  track: track(0),
  isPlaying: true,
  positionMs: 10_000,
  at: 1000,
  shuffle: true,
  repeat: 'context',
  volume: 0.4,
  queue: Array.from({ length: 50 }, (_, i) => track(i + 1)),
  contextUri: 'spotify:playlist:x',
  djSpeaking: false,
  activeHere: false,
  activeDevice: 'Handy',
  devices: [{ id: 'p', name: 'Handy', kind: 'phone', active: true, here: false }],
  ...more
})

describe('toRemember', () => {
  it('keeps the track where it is by now, paused, and the start of the queue', () => {
    const kept = toRemember(state(), 6000)!
    expect(kept).toMatchObject({ isPlaying: false, positionMs: 15_000, at: 6000, shuffle: true, repeat: 'context', volume: 0.4, contextUri: 'spotify:playlist:x' })
    expect(kept.track?.uri).toBe('spotify:track:0')
    expect(kept.queue).toHaveLength(30)
  })

  it('keeps nothing of the devices, which only Spotify knows', () => {
    expect(toRemember(state(), 6000)).toMatchObject({ activeHere: true, activeDevice: null, devices: [] })
  })

  it('keeps nothing while nothing plays, while the DJ talks, or of what is no track', () => {
    expect(toRemember(state({ track: null }), 0)).toBeNull()
    expect(toRemember(state({ djSpeaking: true }), 0)).toBeNull()
    expect(toRemember(state({ track: { ...track(0), uri: 'spotify:episode:e' } }), 0)).toBeNull()
  })
})

describe('fromRemembered', () => {
  it('gives back what was kept, as of now', () => {
    const kept = JSON.parse(JSON.stringify(toRemember(state(), 6000)))
    const shown = fromRemembered(kept, 99_000)!
    expect(shown).toMatchObject({ isPlaying: false, positionMs: 15_000, at: 99_000, shuffle: true, repeat: 'context', volume: 0.4 })
    expect(shown.track).toEqual(track(0))
    expect(shown.queue[29]).toEqual(track(30))
  })

  it('is paused whatever was kept, and stays within the track', () => {
    const shown = fromRemembered({ ...state(), isPlaying: true, positionMs: 999_999 }, 5)!
    expect(shown.isPlaying).toBe(false)
    expect(shown.positionMs).toBe(200_000)
  })

  it('makes nothing of what is no state', () => {
    for (const kept of [null, undefined, 'x', 7, {}, { track: null, queue: [] }, { track: { uri: 'spotify:track:1' }, queue: [] }, { track: track(0) }]) expect(fromRemembered(kept, 0)).toBeNull()
  })

  it('leaves out entries of the queue that are no tracks, and fills in what is missing', () => {
    const shown = fromRemembered({ track: track(0), queue: [track(1), null, { uri: 'x' }, track(2)] }, 0)!
    expect(shown.queue.map((t) => t.uri)).toEqual(['spotify:track:1', 'spotify:track:2'])
    expect(shown).toMatchObject({ positionMs: 0, shuffle: false, repeat: 'off', volume: null, contextUri: null })
  })
})
