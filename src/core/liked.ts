// The liked songs of one artist.

import type { Track } from './protocol'

/** Whether the artist is one of those of the track. */
export const byArtist = (track: Track, artistUri: string): boolean =>
  track.artistUri === artistUri || !!track.artistList?.some((artist) => artist.uri === artistUri)

/**
 * What plays only the liked songs of an artist, the way Spotify's apps play them from an artist's
 * page. It hangs off the user's own address for the liked songs; where that is not known, nothing.
 */
export function likedByArtistContext(likedContext: string, artistUri: string): string | null {
  const id = artistUri.startsWith('spotify:artist:') ? artistUri.slice('spotify:artist:'.length) : ''
  return /^spotify:user:[^:]+:collection$/.test(likedContext) && id ? `${likedContext}:artist:${id}` : null
}
