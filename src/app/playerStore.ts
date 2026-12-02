// What the player is doing, for every part of the UI that shows some of it. Each part asks for just
// the piece it shows and is drawn again only when that piece changes: a row of a list when it becomes
// the one playing, the position slider four times a second, most of the rest hardly ever.

import { useSyncExternalStore } from 'react'
import { positionAt, upcoming, type EngineApi, type EngineStatus, type Entity, type PlayerState, type PlayRequest, type QueueEntry, type Track } from '../core/protocol'
import { sharedState } from '../core/share'
import { createStore } from '../core/store'
import { engine } from '../platform/engine'
import { rememberedLibrary } from './cache'
import type { Loaded } from './data'
import { everyVisible } from './visible'

export type SleepTimer = { kind: 'off' } | { kind: 'at'; at: number } | { kind: 'track' }

export interface Toast {
  id: number
  text: string
  kind: 'info' | 'error'
}

export interface PlayerData {
  status: EngineStatus
  state: PlayerState | null
  /** Uri of the track or list that was asked for and has not started yet. */
  pending: string | null
  toast: Toast | null
  sleep: SleepTimer
  /** The user's playlists, albums and artists; loaded once and shared by everything that lists them. */
  library: Loaded<Entity[]>
  /** What the queue shows as coming up, without entries whose title has not arrived yet. */
  upNext: Track[]
}

export const store = createStore<PlayerData>({
  status: { loggedIn: null, ready: false, blocked: false },
  state: null,
  pending: null,
  toast: null,
  sleep: { kind: 'off' },
  // Starts with what the last session saw, so the playlists are there before Spotify has answered.
  library: rememberedLibrary ? { status: 'ready', data: rememberedLibrary } : { status: 'loading' },
  upNext: []
})

/** What the player is doing right now, for code that acts on it rather than shows it. */
export const playerNow = store.get

/**
 * A piece of what the player is doing. `select` must hand out something held in the store or a plain
 * value, never an object made on the spot: that would look new every time and never come to rest.
 */
export function usePlayerValue<T>(select: (data: PlayerData) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.get()))
}

/** A piece of the playback state. */
export const usePlayback = <T>(select: (state: PlayerState | null) => T): T => usePlayerValue((data) => select(data.state))

export const useTrack = (): Track | null => usePlayback((state) => state?.track ?? null)

/** 0 if this is not what plays, 1 if it is and is paused, 2 if it is playing. */
export type Mark = 0 | 1 | 2
const mark = (is: boolean, state: PlayerState | null): Mark => (!is ? 0 : state?.isPlaying ? 2 : 1)

/** Whether this track is the one playing. */
export const usePlayMark = (trackUri: string): Mark => usePlayback((state) => mark(state?.track?.uri === trackUri, state))

/** Whether this album, playlist or artist is what is being played from. */
export const useContextMark = (contextUri: string | null): Mark => usePlayback((state) => mark(contextUri !== null && state?.contextUri === contextUri, state))

export const useIsPending = (uri: string | null): boolean => usePlayerValue((data) => uri !== null && data.pending === uri)

// The position moves on by itself while something plays. It is read off a clock that is set a few
// times a second, not off the time of asking: whoever shows it is told when the clock was set, and
// asking twice in between gives the same answer.
const TICK_MS = 250
let clock = Date.now()
const watching = new Set<() => void>()
let stopTicking: (() => void) | null = null

function syncTicking(): void {
  const wanted = watching.size > 0 && store.get().state?.isPlaying === true
  if (wanted && !stopTicking) {
    stopTicking = everyVisible(TICK_MS, () => {
      clock = Date.now()
      for (const listener of [...watching]) listener()
    })
  } else if (!wanted && stopTicking) {
    stopTicking()
    stopTicking = null
  }
}

function watchPosition(listener: () => void): () => void {
  watching.add(listener)
  const leave = store.subscribe(listener)
  syncTicking()
  return () => {
    watching.delete(listener)
    leave()
    syncTicking()
  }
}

const positionBy = (at: number): number => {
  const state = store.get().state
  return state ? positionAt(state, at) : 0
}

/**
 * Something that depends on the playback position, such as the second to show or the lyric line that
 * is being sung. Whoever uses it is drawn again when what `pick` gives changes, not on every tick.
 */
export function usePositionOf<T>(pick: (positionMs: number) => T): T {
  return useSyncExternalStore(watchPosition, () => pick(positionBy(clock)))
}

/** The playback position at this very moment, for acting on it. */
export const positionNow = (): number => positionBy(Date.now())

function upNextOf(before: PlayerData, state: PlayerState): Track[] {
  if (before.state && before.state.queue === state.queue && before.state.contextUri === state.contextUri) return before.upNext
  // A track whose title has not arrived yet would be an empty row; it joins the list once it has one.
  const next = upcoming(state).filter((track) => track.name)
  const same = next.length === before.upNext.length && next.every((track, i) => track === before.upNext[i])
  return same ? before.upNext : next
}

/** Takes in what the engine reports. */
export function takeState(next: PlayerState): void {
  clock = Date.now()
  store.set((now) => {
    const state = sharedState(now.state, next)
    return { state, upNext: upNextOf(now, state) }
  })
  syncTicking()
}

let toastId = 0
const show = (text: string, kind: Toast['kind']): void => store.set({ toast: { id: ++toastId, text, kind } })

export const notify = (text: string): void => show(text, 'info')
export const fail = (text: string): void => show(text, 'error')

/** Runs a command; a failure is shown as a toast instead of being thrown. `done` is shown on success. */
export function run(action: (api: EngineApi) => Promise<unknown>, done?: string): void {
  action(engine.api).then(
    () => done && show(done, 'info'),
    (err: Error) => show(err.message, 'error')
  )
}

/** What was playing when the pending request was made. */
let playingBefore: string | undefined
export const playingBeforePending = (): string | undefined => playingBefore

/** Starts playback and marks the request as pending until Spotify reports it. */
export function play(request: PlayRequest): void {
  playingBefore = store.get().state?.track?.uri
  store.set({ pending: request.trackUri ?? request.contextUri })
  engine.api.play(request).catch((err: Error) => {
    store.set({ pending: null })
    show(err.message, 'error')
  })
}

/** Jumps ahead to an entry of the queue, and marks it as pending until Spotify plays it. */
export function skipTo(entry: QueueEntry): void {
  store.set({ pending: entry.uri })
  engine.api.skipTo({ uri: entry.uri, uid: entry.uid, provider: entry.provider }).catch((err: Error) => {
    store.set((now) => (now.pending === entry.uri ? { pending: null } : {}))
    show(err.message, 'error')
  })
}

/** Play/pause, shown at once instead of after Spotify's confirmation. */
export function toggle(): void {
  const now = Date.now()
  clock = now
  // Only what a pause changes is new; the track and the queue stay the objects they were.
  store.set(({ state }) => (state ? { state: { ...state, isPlaying: !state.isPlaying, positionMs: positionAt(state, now), at: now } } : {}))
  syncTicking()
  run((api) => api.toggle())
}

export const setSleep = (sleep: SleepTimer): void => store.set({ sleep })
