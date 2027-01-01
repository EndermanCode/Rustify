// Which tracks are among the liked songs, as far as this window knows. Shared, so the button in the
// dock, the one under the cover and the menus agree.

import { useEffect, useSyncExternalStore } from 'react'
import { engine } from '../platform/engine'
import { cache } from './cache'

const LIKED_SONGS = 'spotify:collection:tracks'

const known = new Map<string, boolean>()
const listeners = new Set<() => void>()
/** How often each track was liked or unliked here, counted when that is asked for and again once it is done. */
const changes = new Map<string, number>()
const changed = (uri: string): void => void changes.set(uri, (changes.get(uri) ?? 0) + 1)

function set(uri: string, liked: boolean): void {
  if (known.get(uri) === liked) return
  known.set(uri, liked)
  listeners.forEach((fn) => fn())
}

const subscribe = (fn: () => void): (() => void) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

const isTrack = (uri: string | null | undefined): uri is string => !!uri && uri.startsWith('spotify:track:')

/** Asks Spotify; the answer reaches everything that shows the track. */
export async function lookUpLiked(uri: string): Promise<boolean | null> {
  if (!isTrack(uri)) return null
  const asked = changes.get(uri)
  try {
    const [liked] = await engine.api.liked([uri])
    // Liked or unliked since: the answer is about how it was before.
    if (changes.get(uri) !== asked) return known.get(uri) ?? null
    set(uri, liked)
    return liked
  } catch {
    // Not knowing is fine: the button then offers to add, as it did before.
    return known.get(uri) ?? null
  }
}

/** True or false once known, null until then and for anything that is not a track. */
export function useLiked(uri: string | null | undefined): boolean | null {
  useEffect(() => {
    if (isTrack(uri)) void lookUpLiked(uri)
  }, [uri])
  return useSyncExternalStore(subscribe, () => (isTrack(uri) ? (known.get(uri) ?? null) : null))
}

/** Adds the track to the liked songs or takes it out; shown at once and taken back if Spotify refuses. */
export async function setLiked(uri: string, liked: boolean): Promise<void> {
  const before = known.get(uri)
  changed(uri)
  set(uri, liked)
  try {
    await (liked ? engine.api.likedAdd([uri]) : engine.api.likedRemove([uri]))
    // The list of liked songs as it was shown is no longer right.
    cache.expire(LIKED_SONGS)
  } catch (err) {
    if (before === undefined) {
      known.delete(uri)
      listeners.forEach((fn) => fn())
    } else set(uri, before)
    throw err
  } finally {
    changed(uri)
  }
}
