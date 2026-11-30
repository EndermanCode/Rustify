// App-wide access to the engine: live status and playback state, plus `run` for commands.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { DJ_URI, positionAt, type EngineApi, type EngineStatus, type Entity, type PlayerState, type PlayRequest, type QueueEntry } from '../core/protocol'
import { engine } from '../platform/engine'
import { answers, rememberedLibrary, rememberLibrary } from './cache'

export type SleepTimer = { kind: 'off' } | { kind: 'at'; at: number } | { kind: 'track' }

export interface Toast {
  id: number
  text: string
  kind: 'info' | 'error'
}

interface PlayerContext {
  status: EngineStatus
  state: PlayerState | null
  api: EngineApi
  /** Runs a command; a failure is shown as a toast instead of being thrown. `done` is shown on success. */
  run(action: (api: EngineApi) => Promise<unknown>, done?: string): void
  /** Starts playback and marks the request as pending until Spotify reports it. */
  play(request: PlayRequest): void
  /** Jumps ahead to an entry of the queue, and marks it as pending until Spotify plays it. */
  skipTo(entry: QueueEntry): void
  /** Uri of the track or list that was asked for and has not started yet. */
  pending: string | null
  /** Play/pause, shown at once instead of after Spotify's confirmation. */
  toggle(): void
  toast: Toast | null
  notify(text: string): void
  sleep: SleepTimer
  setSleep(timer: SleepTimer): void
  /** The user's playlists, albums and artists; loaded once and shared by everything that lists them. */
  library: Loaded<Entity[]>
}

const Context = createContext<PlayerContext | null>(null)

const PENDING_TIMEOUT_MS = 8000
const LIBRARY_RETRIES = 3

export function PlayerProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<EngineStatus>({ loggedIn: null, ready: false, blocked: false })
  const [state, setState] = useState<PlayerState | null>(null)
  const [toast, setToast] = useState<Toast | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [sleep, setSleep] = useState<SleepTimer>({ kind: 'off' })
  const stateRef = useRef(state)
  stateRef.current = state
  const toastId = useRef(0)
  /** What was playing when the pending request was made. */
  const playingBefore = useRef<string | undefined>(undefined)

  useEffect(() => engine.onStatus(setStatus), [])
  useEffect(() => engine.onState(setState), [])

  const show = useCallback((text: string, kind: Toast['kind']) => setToast({ id: ++toastId.current, text, kind }), [])
  const notify = useCallback((text: string) => show(text, 'info'), [show])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), toast.kind === 'error' ? 5000 : 2600)
    return () => clearTimeout(t)
  }, [toast])

  const run = useCallback(
    (action: (api: EngineApi) => Promise<unknown>, done?: string) => {
      action(engine.api).then(
        () => done && show(done, 'info'),
        (err: Error) => show(err.message, 'error')
      )
    },
    [show]
  )

  const play = useCallback(
    (request: PlayRequest) => {
      playingBefore.current = stateRef.current?.track?.uri
      setPending(request.trackUri ?? request.contextUri)
      engine.api.play(request).catch((err: Error) => {
        setPending(null)
        show(err.message, 'error')
      })
    },
    [show]
  )

  const skipTo = useCallback(
    (entry: QueueEntry) => {
      setPending(entry.uri)
      engine.api.skipTo({ uri: entry.uri, uid: entry.uid, provider: entry.provider }).catch((err: Error) => {
        setPending((now) => (now === entry.uri ? null : now))
        show(err.message, 'error')
      })
    },
    [show]
  )

  // The request is no longer pending once Spotify plays it, or after a while in any case.
  const playingUri = state?.track?.uri
  const contextUri = state?.contextUri
  useEffect(() => {
    if (pending === null) return
    if (pending === playingUri || pending === contextUri) return setPending(null)
    const t = setTimeout(() => {
      setPending(null)
      // Spotify does not offer the DJ in every player and then ignores the request without a word.
      if (pending === DJ_URI && stateRef.current?.track?.uri === playingBefore.current) {
        show('Der DJ ist hier nicht gestartet. Starte ihn am Handy – dann lässt er sich von hier steuern und übernehmen.', 'error')
      }
    }, PENDING_TIMEOUT_MS)
    return () => clearTimeout(t)
  }, [pending, playingUri, contextUri, show])

  const toggle = useCallback(() => {
    setState((s) => (s ? { ...s, isPlaying: !s.isPlaying, positionMs: positionAt(s, Date.now()), at: Date.now() } : s))
    run((api) => api.toggle())
  }, [run])

  useEffect(() => {
    if (sleep.kind === 'off') return
    const t = setInterval(() => {
      const now = Date.now()
      const s = stateRef.current
      const due = sleep.kind === 'at' ? now >= sleep.at : !!s?.track && s.isPlaying && positionAt(s, now) >= s.track.durationMs - 1500
      if (!due) return
      setSleep({ kind: 'off' })
      run((api) => api.pause(), 'Sleep-Timer: Wiedergabe pausiert')
    }, 500)
    return () => clearInterval(t)
  }, [sleep, run])

  // Starts with what the last session saw, so the playlists are there before Spotify has answered.
  const [library, setLibrary] = useState<Loaded<Entity[]>>(() => (rememberedLibrary ? { status: 'ready', data: rememberedLibrary } : { status: 'loading' }))
  useEffect(() => {
    if (status.loggedIn === null) return
    if (!status.loggedIn) {
      rememberLibrary(null)
      setLibrary({ status: 'loading' })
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
          setLibrary((old) => (old.status === 'ready' && JSON.stringify(old.data) === fresh ? old : { status: 'ready', data }))
        },
        (err: Error) => {
          if (stale) return
          if (attempt < LIBRARY_RETRIES) retry = setTimeout(() => load(attempt + 1), 2000 * (attempt + 1))
          else setLibrary((old) => (old.status === 'ready' ? old : { status: 'error', message: err.message }))
        }
      )
    }
    load(0)
    return () => {
      stale = true
      clearTimeout(retry)
    }
  }, [status.loggedIn])

  const value = useMemo(
    () => ({ status, state, api: engine.api, run, play, skipTo, pending, toggle, toast, notify, sleep, setSleep, library }),
    [status, state, run, play, skipTo, pending, toggle, toast, notify, sleep, library]
  )
  return <Context.Provider value={value}>{children}</Context.Provider>
}

export function usePlayer(): PlayerContext {
  const value = useContext(Context)
  if (!value) throw new Error('usePlayer outside PlayerProvider')
  return value
}

/** Current playback position, re-evaluated a few times per second while playing. */
export function usePosition(state: PlayerState | null, intervalMs = 250): number {
  const [, tick] = useState(0)
  useEffect(() => {
    if (!state?.isPlaying) return
    const t = setInterval(() => tick((n) => n + 1), intervalMs)
    return () => clearInterval(t)
  }, [state?.isPlaying, intervalMs])
  return state ? positionAt(state, Date.now()) : 0
}

export type Loaded<T> = { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; message: string }

const known = <T,>(key: string | null): Loaded<T> => (key !== null && answers.has(key) ? { status: 'ready', data: answers.get(key) as T } : { status: 'loading' })

/**
 * Loads data from the engine whenever `key` changes; stale answers are dropped. What was loaded before
 * in this session is shown at once and replaced when the fresh answer arrives.
 */
export function useEngineData<T>(key: string | null, load: (api: EngineApi) => Promise<T>): Loaded<T> {
  // The answer is kept with the key it belongs to: once the key changes, the old answer no longer
  // counts, not even for the one render before the new request starts.
  const [held, setHeld] = useState<{ key: string | null; result: Loaded<T> }>(() => ({ key, result: known(key) }))
  const result = held.key === key ? held.result : known<T>(key)
  useEffect(() => {
    if (key === null) return
    let stale = false
    setHeld({ key, result: known(key) })
    load(engine.api).then(
      (data) => {
        answers.set(key, data)
        if (!stale) setHeld({ key, result: { status: 'ready', data } })
      },
      // An answer from earlier is better than an error message in its place.
      (err: Error) => !stale && !answers.has(key) && setHeld({ key, result: { status: 'error', message: err.message } })
    )
    return () => {
      stale = true
    }
    // `load` is recreated on every render; `key` is what identifies the request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return result
}
