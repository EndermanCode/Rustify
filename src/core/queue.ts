// Rearranging the queue: where an entry goes when it is dragged somewhere else in it.

import type { QueueEntry } from './protocol'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

/** Where in the queue something is to go: in front of one entry, or right behind one. */
export type QueuePlace = { before: QueueEntry } | { after: QueueEntry }

/** Whether an entry of Spotify's queue is the one meant. The uid tells entries apart; without one, the track and where it comes from have to do. */
export const isEntry = (raw: Json, entry: QueueEntry): boolean =>
  entry.uid ? raw?.uid === entry.uid : raw?.uri === entry.uri && (!entry.provider || raw?.provider === entry.provider)

/**
 * Spotify's list of what comes next, with `entry` moved to `place`. Null if either is not in it.
 *
 * Spotify plays what the user queued before the rest of the list, and shows it as its own part. An
 * entry put in front of one the user queued is therefore one the user queued as well.
 */
export function rearranged(next: Json[], entry: QueueEntry, place: QueuePlace): Json[] | null {
  const from = next.findIndex((raw) => isEntry(raw, entry))
  if (from < 0) return null
  const moving = next[from]
  const rest = next.filter((_, i) => i !== from)
  const neighbour = 'before' in place ? place.before : place.after
  const near = rest.findIndex((raw) => isEntry(raw, neighbour))
  if (near < 0) return null
  const at = 'before' in place ? near : near + 1
  const joins = moving.provider !== 'queue' && rest.slice(at).some((raw) => raw?.provider === 'queue')
  const moved = joins ? { ...moving, provider: 'queue', metadata: { ...moving.metadata, is_queued: 'true' } } : moving
  return [...rest.slice(0, at), moved, ...rest.slice(at)]
}

/** Whether `entry` is at `place` in Spotify's list of what comes next. */
export function isAt(next: Json[], entry: QueueEntry, place: QueuePlace): boolean {
  const at = next.findIndex((raw) => isEntry(raw, entry))
  if (at < 0) return false
  return 'before' in place ? isEntry(next[at + 1], place.before) : at > 0 && isEntry(next[at - 1], place.after)
}

/**
 * Where an entry dropped at `index` of the list shown is to go: in front of the entry that is there
 * now, or behind the last one if it was dropped at the end. `list` is without the entry being moved.
 */
export function placeAt(list: QueueEntry[], index: number): QueuePlace | null {
  if (list.length === 0) return null
  return index < list.length ? { before: list[Math.max(0, index)] } : { after: list[list.length - 1] }
}

/** `list` with the entry at `from` moved to `to`, `to` counted in the list without it. */
export function moved<T>(list: T[], from: number, to: number): T[] {
  const rest = list.filter((_, i) => i !== from)
  return [...rest.slice(0, to), list[from], ...rest.slice(to)]
}
