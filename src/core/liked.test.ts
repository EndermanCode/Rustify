import { describe, expect, it } from 'vitest'
import { byArtist, likedByArtistContext } from './liked'
import type { Track } from './protocol'

const track = (extra: Partial<Track>): Track => ({ uri: 'spotify:track:1', name: 'T', artists: 'A', album: '', cover: null, durationMs: 1, ...extra })

describe('byArtist', () => {
  it('finds the artist first named or named among others', () => {
    expect(byArtist(track({ artistUri: 'spotify:artist:a' }), 'spotify:artist:a')).toBe(true)
    expect(byArtist(track({ artistUri: 'spotify:artist:x', artistList: [{ name: 'X', uri: 'spotify:artist:x' }, { name: 'A', uri: 'spotify:artist:a' }] }), 'spotify:artist:a')).toBe(true)
    expect(byArtist(track({ artistUri: 'spotify:artist:x' }), 'spotify:artist:a')).toBe(false)
  })
})

describe('likedByArtistContext', () => {
  it('hangs the artist off the user’s liked songs', () => {
    expect(likedByArtistContext('spotify:user:jo:collection', 'spotify:artist:abc')).toBe('spotify:user:jo:collection:artist:abc')
  })
  it('gives nothing where the liked songs have no address of the user’s', () => {
    expect(likedByArtistContext('spotify:collection:tracks', 'spotify:artist:abc')).toBeNull()
    expect(likedByArtistContext('spotify:user:jo:collection', 'spotify:album:abc')).toBeNull()
  })
})
