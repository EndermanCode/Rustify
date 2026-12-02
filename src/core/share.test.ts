import { describe, expect, it } from 'vitest'
import type { PlayerState, Track } from './protocol'
import { keyed, sharedList, sharedState } from './share'

const track = (n: number, more: Partial<Track> = {}): Track => ({ uri: `spotify:track:${n}`, uid: `u${n}`, name: `Song ${n}`, artists: 'A', album: 'B', cover: null, durationMs: 1000, ...more })

const state = (more: Partial<PlayerState> = {}): PlayerState => ({
  track: track(0),
  isPlaying: true,
  positionMs: 0,
  at: 0,
  shuffle: false,
  repeat: 'off',
  volume: 0.5,
  queue: [track(1), track(2), track(3)],
  contextUri: 'spotify:playlist:x',
  djSpeaking: false,
  activeHere: true,
  activeDevice: 'Here',
  devices: [{ id: 'a', name: 'Here', kind: 'computer', active: true, here: true }],
  ...more
})

describe('sharedState', () => {
  it('keeps every part of a state that arrived again unchanged', () => {
    const before = state()
    const next = sharedState(before, structuredClone({ ...before, positionMs: 1000, at: 1000 }))
    expect(next.positionMs).toBe(1000)
    expect(next.track).toBe(before.track)
    expect(next.queue).toBe(before.queue)
    expect(next.devices).toBe(before.devices)
  })

  it('takes the new track when it is another one', () => {
    const before = state()
    const next = sharedState(before, structuredClone(state({ track: track(1), queue: [track(2), track(3)] })))
    expect(next.track).not.toBe(before.track)
    expect(next.track?.uri).toBe('spotify:track:1')
    // The queue is another list, but made of the entries that were there.
    expect(next.queue).not.toBe(before.queue)
    expect(next.queue[0]).toBe(before.queue[1])
    expect(next.queue[1]).toBe(before.queue[2])
  })

  it('takes an entry whose details arrived as new, and leaves the others', () => {
    const before = state({ queue: [track(1, { name: '' }), track(2)] })
    const next = sharedState(before, structuredClone(state({ queue: [track(1), track(2)] })))
    expect(next.queue[0]).not.toBe(before.queue[0])
    expect(next.queue[0].name).toBe('Song 1')
    expect(next.queue[1]).toBe(before.queue[1])
  })

  it('notices a track that lost or gained a field', () => {
    const before = state({ track: track(0, { queued: true }) })
    expect(sharedState(before, structuredClone(state())).track).not.toBe(before.track)
  })

  it('handles there being no track, before or after', () => {
    const before = state({ track: null })
    expect(sharedState(before, structuredClone(state())).track?.uri).toBe('spotify:track:0')
    expect(sharedState(state(), structuredClone(before)).track).toBeNull()
    expect(sharedState(null, before)).toBe(before)
  })
})

describe('sharedList', () => {
  it('tells entries with the same uri apart by their uid', () => {
    const before = [track(1, { uid: 'a' }), track(1, { uid: 'b' })]
    const next = sharedList(before, structuredClone([before[1], before[0]]), (t) => `${t.uid}|${t.uri}`)
    expect(next[0]).toBe(before[1])
    expect(next[1]).toBe(before[0])
  })
})

describe('keyed', () => {
  it('names entries by uid, else by uri, and counts repeats', () => {
    const items = [track(1), track(2, { uid: undefined }), track(2, { uid: undefined }), track(1)]
    expect(keyed(items).map(([key]) => key)).toEqual(['u1', 'spotify:track:2', 'spotify:track:2#1', 'u1#1'])
  })

  it('gives an entry the same name when one before it goes away', () => {
    const items = [track(1), track(2), track(3)]
    expect(keyed(items.slice(1)).map(([key]) => key)).toEqual(keyed(items).slice(1).map(([key]) => key))
  })
})
