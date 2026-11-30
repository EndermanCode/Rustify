// Loading what the views show: lists, artists, searches, lyrics, clips. What was loaded before is shown
// at once; a failure is tried again before anybody is bothered with it.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { refreshed } from '../core/paging'
import { DJ_URI, kindOf, type EngineApi } from '../core/protocol'
import { engine } from '../platform/engine'
import { cache, isTrackList } from './cache'

export type Loaded<T> = { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; message: string; retry?(): void }

type Load<T> = (api: EngineApi) => Promise<T>

/** A request that failed is made again after these pauses, before the failure is shown. */
const RETRY_AFTER_MS = [700, 2200]
/** What is being loaded right now, so that nothing is asked for twice at the same time. */
const loading = new Map<string, Promise<unknown>>()

/** Loads `key` and keeps the answer. Asking again while it is under way joins the request already made. */
function fetch<T>(key: string, load: Load<T>): Promise<T> {
  const running = loading.get(key)
  if (running) return running as Promise<T>
  const job = load(engine.api)
    .then((data) => {
      const before = cache.get(key)
      // The start of a long list, loaded afresh, keeps the stretches loaded after it if it is unchanged.
      cache.set(key, isTrackList(data) ? refreshed(isTrackList(before) ? before : undefined, data) : data)
      return data
    })
    .finally(() => loading.delete(key))
  loading.set(key, job)
  return job
}

/**
 * Loads data from the engine whenever `key` changes. What was loaded before is shown at once: without
 * asking again if it is recent, otherwise while a fresh answer is fetched. A failure is retried a couple
 * of times; if it stays, and there is nothing to show, the result says so and offers to try again.
 * @param patient false for what is not worth asking twice: a failure is then final
 */
export function useEngineData<T>(key: string | null, load: Load<T>, patient = true): Loaded<T> {
  const subscribe = useCallback((listener: () => void) => (key === null ? () => {} : cache.subscribe(key, listener)), [key])
  const data = useSyncExternalStore(subscribe, () => (key === null ? undefined : cache.get<T>(key)))
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null)
  const [asked, setAsked] = useState(0)
  // `load` is recreated on every render; `key` is what identifies the request.
  const loader = useRef(load)
  loader.current = load

  useEffect(() => {
    if (key === null || cache.fresh(key)) return
    let left = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const attempt = (n: number): void => {
      fetch(key, (api) => loader.current(api)).then(
        () => !left && setFailure(null),
        (err: Error) => {
          if (left) return
          if (patient && n < RETRY_AFTER_MS.length) timer = setTimeout(() => attempt(n + 1), RETRY_AFTER_MS[n])
          else setFailure({ key, message: err.message })
        }
      )
    }
    attempt(0)
    return () => {
      left = true
      clearTimeout(timer)
    }
  }, [key, asked, patient])

  const retry = useCallback(() => {
    setFailure(null)
    setAsked((n) => n + 1)
  }, [])

  if (key !== null && data !== undefined) return { status: 'ready', data }
  // An answer from earlier is better than an error message in its place, so a failure shows only without one.
  if (key !== null && failure?.key === key) return { status: 'error', message: failure.message, retry }
  return { status: 'loading' }
}

/** At most this many views are loaded ahead at a time; a pointer sweeping over a row of cards must not start a dozen. */
const AHEAD_AT_ONCE = 2
const DWELL_MS = 150
let dwell: ReturnType<typeof setTimeout> | undefined

/** Loads a playlist, album or artist before it is opened, unless it was loaded just now. */
export function loadAhead(uri: string): void {
  if (uri === DJ_URI || cache.fresh(uri) || loading.has(uri) || loading.size >= AHEAD_AT_ONCE) return
  const kind = kindOf(uri)
  const load: Load<unknown> | null = kind === 'album' ? (api) => api.album(uri) : kind === 'artist' ? (api) => api.artist(uri) : kind === 'playlist' || kind === 'collection' ? (api) => api.playlist(uri) : null
  // Nobody asked for it yet, so nobody needs to hear that it failed.
  if (load) fetch(uri, load).catch(() => {})
}

/**
 * For whatever opens a view when clicked: a pointer resting on it is taken as a sign that the click is
 * coming, and the view is loaded ahead, so that it is there when it does.
 */
export const aheadOnHover = (uri: string): { onPointerEnter(): void; onPointerLeave(): void } => ({
  onPointerEnter() {
    clearTimeout(dwell)
    dwell = setTimeout(() => loadAhead(uri), DWELL_MS)
  },
  onPointerLeave: () => clearTimeout(dwell)
})
