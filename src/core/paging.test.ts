import { describe, expect, it } from 'vitest'
import { hasMore, refreshed, withoutEntry, withPage } from './paging'
import type { Track, TrackList } from './protocol'

const track = (n: number): Track => ({ uri: `spotify:track:${n}`, uid: `u${n}`, name: `T${n}`, artists: 'A', album: 'B', cover: null, durationMs: 1000 })
const tracks = (from: number, to: number): Track[] => Array.from({ length: to - from }, (_, i) => track(from + i))
const list = (shown: Track[], covered: number, total: number): TrackList => ({ uri: 'spotify:playlist:p', contextUri: 'spotify:playlist:p', kind: 'playlist', name: 'P', subtitle: '', image: null, tracks: shown, total, covered })

describe('withPage', () => {
  it('carries on where Spotify left off, not where the shown tracks end', () => {
    // 100 entries looked at, 3 of them episodes that are not shown.
    const first = list(tracks(0, 97), 100, 250)
    expect(hasMore(first)).toBe(true)
    const second = withPage(first, { tracks: tracks(97, 197), covered: 100 })
    expect(second.covered).toBe(200)
    expect(second.tracks.length).toBe(197)
    const third = withPage(second, { tracks: tracks(197, 245), covered: 50 })
    expect(third.covered).toBe(250)
    expect(hasMore(third)).toBe(false)
    expect(new Set(third.tracks.map((t) => t.uid)).size).toBe(245)
  })

  it('does not add an entry twice', () => {
    const merged = withPage(list(tracks(0, 10), 10, 30), { tracks: tracks(8, 18), covered: 10 })
    expect(merged.tracks.map((t) => t.uid)).toEqual(tracks(0, 18).map((t) => t.uid))
  })

  it('takes an empty stretch for the end of the list', () => {
    const ended = withPage(list(tracks(0, 10), 10, 30), { tracks: [], covered: 0 })
    expect(hasMore(ended)).toBe(false)
    expect(ended.total).toBe(10)
  })

  it('counts a stretch of nothing but entries that cannot be shown', () => {
    const merged = withPage(list(tracks(0, 10), 10, 30), { tracks: [], covered: 10 })
    expect(merged.covered).toBe(20)
    expect(hasMore(merged)).toBe(true)
  })
})

describe('withoutEntry', () => {
  it('moves everything after the entry up by one', () => {
    const all = tracks(0, 10)
    const shorter = withoutEntry(list(all, 10, 30), all[3])
    expect(shorter.tracks.length).toBe(9)
    expect(shorter.covered).toBe(9)
    expect(shorter.total).toBe(29)
    // The next stretch starts with what was entry 10 and is now entry 9: nothing is skipped.
    expect(withPage(shorter, { tracks: tracks(10, 20), covered: 10 }).tracks.map((t) => t.uid)).toEqual([...tracks(0, 3), ...tracks(4, 20)].map((t) => t.uid))
  })

  it('takes out only the one entry when a track is in the list twice', () => {
    const twice = [track(1), { ...track(1), uid: 'again' }, track(2)]
    expect(withoutEntry(list(twice, 3, 3), twice[1]).tracks.map((t) => t.uid)).toEqual(['u1', 'u2'])
  })

  it('leaves the list alone if the entry is not in it', () => {
    const l = list(tracks(0, 3), 3, 3)
    expect(withoutEntry(l, track(9))).toBe(l)
  })
})

describe('refreshed', () => {
  const long = list(tracks(0, 250), 250, 400)

  it('keeps the further stretches when the start of the list is unchanged', () => {
    const again = refreshed(long, list(tracks(0, 100), 100, 400))
    expect(again.tracks.length).toBe(250)
    expect(again.covered).toBe(250)
  })

  it('takes what is new about the list from the fresh start', () => {
    expect(refreshed(long, { ...list(tracks(0, 100), 100, 400), name: 'Renamed' }).name).toBe('Renamed')
  })

  it('drops them when the list has changed', () => {
    const reordered = [track(5), ...tracks(0, 5), ...tracks(6, 100)]
    expect(refreshed(long, list(reordered, 100, 400)).tracks.length).toBe(100)
    expect(refreshed(long, list(tracks(0, 100), 100, 401)).covered).toBe(100)
  })

  it('takes the fresh list when there was none, or none longer', () => {
    const fresh = list(tracks(0, 100), 100, 400)
    expect(refreshed(undefined, fresh)).toBe(fresh)
    expect(refreshed(list(tracks(0, 50), 50, 400), fresh)).toBe(fresh)
  })
})
