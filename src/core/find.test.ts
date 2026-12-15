import { describe, expect, it } from 'vitest'
import { find, fold } from './find'
import type { Track } from './protocol'

const track = (name: string, artists: string, album: string): Track => ({ uri: `spotify:track:${name}`, name, artists, album, cover: null, durationMs: 1 })
const tracks = [track('Halo', 'Beyoncé', 'I Am… Sasha Fierce'), track('Über den Wolken', 'Reinhard Mey', 'Wie vor Jahr und Tag'), track('Wolke 4', 'Philipp Dittberner, Marv', '2:33'), track('Blue Monday', 'New Order', 'Substance')]
const names = (query: string): string[] => find(tracks, query).tracks.map((t) => t.name)

describe('find', () => {
  it('gives everything for an empty query, each at its place', () => {
    expect(find(tracks, '   ')).toEqual({ tracks, places: [0, 1, 2, 3] })
  })

  it('looks in the title, the artists and the album', () => {
    expect(names('halo')).toEqual(['Halo'])
    expect(names('marv')).toEqual(['Wolke 4'])
    expect(names('substance')).toEqual(['Blue Monday'])
  })

  it('does not mind case or accents, either way round', () => {
    expect(names('BEYONCE')).toEqual(['Halo'])
    expect(names('uber')).toEqual(['Über den Wolken'])
    expect(names('Wölk')).toEqual(['Über den Wolken', 'Wolke 4'])
  })

  it('wants every word, wherever it is', () => {
    expect(names('wolke marv')).toEqual(['Wolke 4'])
    expect(names('order blue')).toEqual(['Blue Monday'])
    expect(names('wolke mey')).toEqual(['Über den Wolken'])
    expect(names('wolke order')).toEqual([])
  })

  it('says where in the list each find is', () => {
    expect(find(tracks, 'wolk').places).toEqual([1, 2])
  })
})

describe('fold', () => {
  it('lowers the case and takes the accents off', () => {
    expect(fold('Sigur Rós – Ágætis')).toBe('sigur ros – agætis')
  })
})
