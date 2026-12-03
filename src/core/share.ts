// The playback state arrives from the other window as a copy: every object in it is new, whether or
// not anything changed. Here the unchanged parts are swapped for the ones already held, so that "is it
// the same object" answers "did it change" — which is what lets a list re-draw only the rows that did.

import type { PlayerState } from './protocol'

/** Whether two flat objects hold the same values under the same names. */
function alike(a: object, b: object): boolean {
  const keys = Object.keys(a) as (keyof typeof a)[]
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((key) => Object.is(a[key], (b as typeof a)[key]))
}

const kept = <T extends object>(before: T | null | undefined, next: T | null): T | null => (before && next && alike(before, next) ? before : next)

/**
 * A list with every entry that was already there, by `id`, taken from `before`. If all of it was there
 * in the same order, `before` itself.
 */
export function sharedList<T extends object>(before: readonly T[] | undefined, next: T[], id: (item: T) => string): T[] {
  if (!before) return next
  const held = new Map<string, T>()
  for (const item of before) held.set(id(item), item)
  let same = before.length === next.length
  const out = next.map((item, i) => {
    const old = held.get(id(item))
    const use = old && alike(old, item) ? old : item
    if (use !== before[i]) same = false
    return use
  })
  return same ? (before as T[]) : out
}

/** `next`, with every part that did not change taken from `before`. */
export function sharedState(before: PlayerState | null, next: PlayerState): PlayerState {
  if (!before) return next
  return {
    ...next,
    track: kept(before.track, next.track),
    queue: sharedList(before.queue, next.queue, (track) => `${track.uid ?? ''}|${track.uri}`),
    devices: sharedList(before.devices, next.devices, (device) => device.id)
  }
}

/**
 * Each item with a name that tells it from the others and stays the same when the list around it
 * changes: its uid, else its uri, with a count for one that is there more than once.
 */
export function keyed<T extends { uri: string; uid?: string }>(items: readonly T[]): [key: string, item: T][] {
  const seen = new Map<string, number>()
  return items.map((item) => {
    const base = item.uid ?? item.uri
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    return [count === 0 ? base : `${base}#${count}`, item]
  })
}
