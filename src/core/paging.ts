// Long lists arrive in stretches. This keeps count of how far a list has been loaded, in Spotify's own
// numbering, which is not the number of tracks shown: entries that cannot be shown (podcast episodes,
// local files) are left out here but counted there.

import type { Track, TrackList, TrackPage } from './protocol'

/** Whether Spotify has more of the list than was loaded. */
export const hasMore = (list: TrackList): boolean => list.covered < list.total

/** Two tracks of one list are the same entry if their markers match; without markers, if they are the very same object. */
const sameEntry = (a: Track, b: Track): boolean => (a.uid !== undefined || b.uid !== undefined ? a.uid === b.uid : a === b)

/** The list with a further stretch added at its end. */
export function withPage(list: TrackList, page: TrackPage): TrackList {
  // Nothing came although more was promised: the list is shorter than Spotify said, and ends here.
  if (page.covered === 0) return { ...list, total: list.covered }
  // An entry that is already there is not added again, should Spotify hand it out twice.
  const have = new Set(list.tracks.map((track) => track.uid).filter((uid) => uid !== undefined))
  const fresh = page.tracks.filter((track) => track.uid === undefined || !have.has(track.uid))
  return { ...list, tracks: [...list.tracks, ...fresh], covered: list.covered + page.covered }
}

/** The list after one of its entries was taken out at Spotify: everything after it has moved up by one. */
export function withoutEntry(list: TrackList, entry: Track): TrackList {
  const tracks = list.tracks.filter((track) => !sameEntry(track, entry))
  if (tracks.length === list.tracks.length) return list
  return { ...list, tracks, total: Math.max(0, list.total - 1), covered: Math.max(0, list.covered - 1) }
}

/**
 * What to show when the start of a list was loaded afresh while more of it had been loaded before. If
 * the fresh start is the old one, the further stretches still follow on from it and are kept;
 * otherwise the list has changed and only the fresh start is right.
 */
export function refreshed(before: TrackList | undefined, fresh: TrackList): TrackList {
  if (!before || before.covered <= fresh.covered || before.total !== fresh.total || fresh.tracks.length > before.tracks.length) return fresh
  const unchanged = fresh.tracks.every((track, i) => track.uri === before.tracks[i].uri && track.uid === before.tracks[i].uid)
  return unchanged ? { ...fresh, tracks: [...fresh.tracks, ...before.tracks.slice(fresh.tracks.length)], covered: before.covered } : fresh
}
