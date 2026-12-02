// Keeps what the player is doing up to date for as long as the app runs: takes in what the engine
// reports, loads the library, and lets requests, messages and the sleep timer run out. What it keeps
// is read through `playerStore`.

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { DJ_URI, positionAt } from '../core/protocol'
import { engine } from '../platform/engine'
import { rememberLibrary } from './cache'
import { fail, forgetRemembered, playerNow, playingBeforePending, run, setSleep, store, takeState, usePlayback, usePlayerValue } from './playerStore'

export { useEngineData, type Loaded } from './data'
export * from './playerStore'

const PENDING_TIMEOUT_MS = 8000
const LIBRARY_RETRIES = 3

export function PlayerProvider({ children }: { children: ReactNode }) {
  useEffect(() => engine.onStatus((status) => store.set({ status })), [])
  useEffect(() => engine.onState(takeState), [])

  const toast = usePlayerValue((data) => data.toast)
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => store.set((now) => (now.toast === toast ? { toast: null } : {})), toast.kind === 'error' ? 5000 : 2600)
    return () => clearTimeout(t)
  }, [toast])

  // The request is no longer pending once Spotify plays it, or after a while in any case.
  const pending = usePlayerValue((data) => data.pending)
  const playingUri = usePlayback((state) => state?.track?.uri)
  const contextUri = usePlayback((state) => state?.contextUri)
  useEffect(() => {
    if (pending === null) return
    if (pending === playingUri || pending === contextUri) return store.set({ pending: null })
    const t = setTimeout(() => {
      store.set({ pending: null })
      // Spotify does not offer the DJ in every player and then ignores the request without a word.
      if (pending === DJ_URI && playerNow().state?.track?.uri === playingBeforePending()) {
        fail('Der DJ ist hier nicht gestartet. Starte ihn am Handy – dann lässt er sich von hier steuern und übernehmen.')
      }
    }, PENDING_TIMEOUT_MS)
    return () => clearTimeout(t)
  }, [pending, playingUri, contextUri])

  // Runs on a plain timer: it has to pause the music also while the window is in the tray.
  const sleep = usePlayerValue((data) => data.sleep)
  useEffect(() => {
    if (sleep.kind === 'off') return
    const t = setInterval(() => {
      const now = Date.now()
      const s = playerNow().state
      const due = sleep.kind === 'at' ? now >= sleep.at : !!s?.track && s.isPlaying && positionAt(s, now) >= s.track.durationMs - 1500
      if (!due) return
      setSleep({ kind: 'off' })
      run((api) => api.pause(), 'Sleep-Timer: Wiedergabe pausiert')
    }, 500)
    return () => clearInterval(t)
  }, [sleep])

  const loggedIn = usePlayerValue((data) => data.status.loggedIn)
  const [libraryAsked, setLibraryAsked] = useState(0)
  const reloadLibrary = useCallback(() => {
    store.set((now) => (now.library.status === 'error' ? { library: { status: 'loading' } } : {}))
    setLibraryAsked((n) => n + 1)
  }, [])
  useEffect(() => {
    if (loggedIn === null) return
    if (!loggedIn) {
      rememberLibrary(null)
      forgetRemembered()
      store.set({ library: { status: 'loading' } })
      return
    }
    let stale = false
    let retry: ReturnType<typeof setTimeout> | undefined
    // Right after the start Spotify's page may not be able to answer yet; a failure is tried again.
    const load = (attempt: number): void => {
      engine.api.library().then(
        (data) => {
          if (stale) return
          rememberLibrary(data)
          const fresh = JSON.stringify(data)
          // An unchanged library keeps its object, so nothing that shows it has to render again.
          store.set(({ library }) => (library.status === 'ready' && JSON.stringify(library.data) === fresh ? {} : { library: { status: 'ready', data } }))
        },
        (err: Error) => {
          if (stale) return
          if (attempt < LIBRARY_RETRIES) retry = setTimeout(() => load(attempt + 1), 2000 * (attempt + 1))
          else store.set(({ library }) => (library.status === 'ready' ? {} : { library: { status: 'error', message: err.message, retry: reloadLibrary } }))
        }
      )
    }
    load(0)
    return () => {
      stale = true
      clearTimeout(retry)
    }
  }, [loggedIn, libraryAsked, reloadLibrary])

  return children
}
