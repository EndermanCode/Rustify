import { describe, expect, it } from 'vitest'
import { news } from './news'
import type { PlayerState } from './protocol'

const state = (more: Partial<PlayerState> = {}): PlayerState => ({
  track: { uri: 'spotify:track:1', name: 'Song', artists: 'A', album: 'B', cover: null, durationMs: 200_000 },
  isPlaying: true,
  positionMs: 10_000,
  at: 1000,
  shuffle: false,
  repeat: 'off',
  volume: 0.5,
  queue: [],
  contextUri: null,
  djSpeaking: false,
  activeHere: true,
  activeDevice: 'Here',
  devices: [],
  ...more
})

describe('news', () => {
  it('tells the first state there is', () => {
    expect(news(null, state())).toMatchObject({ positionMs: 10_000, at: 1000, isPlaying: true })
  })

  it('is silent while a track simply plays on', () => {
    const told = news(null, state())!
    expect(news(told, state({ positionMs: 11_000, at: 2000 }))).toBeNull()
    expect(news(told, state({ positionMs: 14_950, at: 6000 }))).toBeNull()
  })

  it('is silent while nothing happens to a paused track', () => {
    const told = news(null, state({ isPlaying: false }))!
    expect(news(told, state({ isPlaying: false, at: 5000 }))).toBeNull()
  })

  it('tells of a seek and of playback that fell behind', () => {
    const told = news(null, state())!
    expect(news(told, state({ positionMs: 60_000, at: 2000 }))).not.toBeNull()
    // A second passed, the track moved half of one: it stalled.
    expect(news(told, state({ positionMs: 10_500, at: 2000 }))).not.toBeNull()
    const paused = news(null, state({ isPlaying: false }))!
    expect(news(paused, state({ isPlaying: false, positionMs: 30_000, at: 2000 }))).not.toBeNull()
  })

  it('tells of anything else that changed', () => {
    const told = news(null, state())!
    const later = { positionMs: 11_000, at: 2000 }
    expect(news(told, state({ ...later, isPlaying: false }))).not.toBeNull()
    expect(news(told, state({ ...later, volume: 0.6 }))).not.toBeNull()
    expect(news(told, state({ ...later, shuffle: true }))).not.toBeNull()
    expect(news(told, state({ ...later, queue: [state().track!] }))).not.toBeNull()
    expect(news(told, state({ ...later, track: { ...state().track!, name: 'Other' } }))).not.toBeNull()
  })

  it('tells the state again after a while, changed or not', () => {
    const told = news(null, state())!
    expect(news(told, state({ positionMs: 19_900, at: 10_900 }))).toBeNull()
    expect(news(told, state({ positionMs: 20_000, at: 11_000 }))).not.toBeNull()
  })

  it('measures the next state against the one that was told, not the one that was skipped', () => {
    const told = news(null, state())!
    // Each step is within what is allowed; together they are not.
    expect(news(told, state({ positionMs: 10_800, at: 2000 }))).toBeNull()
    expect(news(told, state({ positionMs: 11_600, at: 3000 }))).not.toBeNull()
  })
})
