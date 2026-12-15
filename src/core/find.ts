// Finding tracks in a list by what is typed: every word has to be somewhere in the title, the artists
// or the album. Upper and lower case do not matter, and neither do accents: "beyonce" finds Beyoncé.

import type { Track } from './protocol'

/** Text as it is compared: lower case, without accents. */
export const fold = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()

export interface Found {
  tracks: Track[]
  /** Where each of them is in the list that was searched; the player has to be told that, not where it is among the finds. */
  places: number[]
}

/** The tracks of `tracks` that `query` fits, in their order. An empty query fits all of them. */
export function find(tracks: readonly Track[], query: string): Found {
  const words = fold(query).split(/\s+/).filter(Boolean)
  const found: Found = { tracks: [], places: [] }
  tracks.forEach((track, place) => {
    if (words.length > 0) {
      const text = fold(`${track.name} ${track.artists} ${track.album}`)
      if (!words.every((word) => text.includes(word))) return
    }
    found.tracks.push(track)
    found.places.push(place)
  })
  return found
}
