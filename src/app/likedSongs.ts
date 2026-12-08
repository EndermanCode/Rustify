// All of the liked songs, for finding the ones of one artist. Spotify hands them out a hundred at a
// time and offers no way to ask for an artist's alone, so every stretch is loaded, one after the
// other, into the same place the list of liked songs is kept: opening that list afterwards finds it
// complete, and loading the list there carries on here.

import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { byArtist } from '../core/liked'
import { hasMore, withPage } from '../core/paging'
import type { Track, TrackList } from '../core/protocol'
import { engine } from '../platform/engine'
import { cache } from './cache'
import { useEngineData } from './data'

export const LIKED_SONGS = 'spotify:collection:tracks'

/** After a stretch failed, the next attempt waits this long. */
const RETRY_MS = 4000

let filling = false
let fillers = 0
let retry: ReturnType<typeof setTimeout> | undefined

/** Loads the next stretch as long as there is one and anybody wants the whole list. */
function fill(): void {
  const list = cache.get<TrackList>(LIKED_SONGS)
  if (filling || fillers === 0 || !list || !hasMore(list)) return
  filling = true
  const { covered } = list
  engine.api.moreTracks(LIKED_SONGS, covered).then(
    (page) => {
      filling = false
      // Only if the list is still where it was when the stretch was asked for.
      cache.update<TrackList>(LIKED_SONGS, (now) => (now.covered === covered ? withPage(now, page) : now))
      fill()
    },
    () => {
      filling = false
      clearTimeout(retry)
      retry = setTimeout(fill, RETRY_MS)
    }
  )
}

/**
 * The liked songs by an artist, newest first, and whether all of the liked songs have been looked
 * through yet. Null while not even their start is there.
 */
export function useLikedBy(artistUri: string): { tracks: Track[]; complete: boolean; contextUri: string } | null {
  const result = useEngineData(LIKED_SONGS, (api) => api.playlist(LIKED_SONGS))
  // What is loaded later goes to the cache, not through `useEngineData` again.
  const list = useSyncExternalStore(
    (listener) => cache.subscribe(LIKED_SONGS, listener),
    () => cache.get<TrackList>(LIKED_SONGS)
  )
  useEffect(() => {
    fillers++
    fill()
    return () => {
      fillers--
    }
  }, [])
  useEffect(() => fill(), [list?.covered])

  const tracks = useMemo(() => list?.tracks.filter((track) => byArtist(track, artistUri)) ?? [], [list?.tracks, artistUri])
  if (result.status !== 'ready' || !list) return null
  return { tracks, complete: !hasMore(list), contextUri: list.contextUri }
}
