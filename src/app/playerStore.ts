// What the player is doing, for every part of the UI that shows some of it. Each part asks for just
// the piece it shows and is drawn again only when that piece changes: a row of a list when it becomes
// the one playing, the position slider four times a second, most of the rest hardly ever.

import { useSyncExternalStore } from 'react'
import { positionAt, upcoming, type EngineApi, type EngineStatus, type Entity, type PlayerState, type PlayRequest, type QueueEntry, type Track } from '../core/protocol'
import { moved, placeAt } from '../core/queue'
import { fromRemembered, toRemember } from '../core/remember'
import { sharedState } from '../core/share'
import { createStore } from '../core/store'
import { engine } from '../platform/engine'
import { keptAs, save } from '../platform/kept'
import { rememberedLibrary } from './cache'
import type { Loaded } from './data'
import { getSettings, updateSettings } from './settings'
import { everyVisible } from './visible'

export type SleepTimer = { kind: 'off' } | { kind: 'at'; at: number; /** What was chosen, for showing the choice. */ minutes: number } | { kind: 'track' }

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
  /**
   * `state` is what was playing when the app was last open, shown until Spotify says what is playing
   * now. That takes a few seconds after a start, and nothing can be heard before.
   */
  remembered: boolean
  /** The user asked for playback while the state was still the remembered one; it starts once Spotify is there. */
  starting: boolean
}

// Only for someone who was logged in last time; nobody else has anything to be shown.
const remembered = rememberedLibrary ? fromRemembered(keptAs('player'), Date.now()) : null

// How loud this app is, is not something Spotify's player keeps: after every start it is at full
// volume. So the app keeps it, and gives it back to the player once that is there.
let wantedVolume: number | null = getSettings().volume
/** Whether this run of the player still has to be given the volume, has just been, or has it. */
let volumeGiven: 'due' | 'sent' | 'done' = wantedVolume === null ? 'done' : 'due'
let volumeSettling: ReturnType<typeof setTimeout> | undefined
let volumeKeeping: ReturnType<typeof setTimeout> | undefined
/** After being given the volume, the player may report the old one for this long. */
const VOLUME_SETTLE_MS = 3000
const VOLUME_KEEP_AFTER_MS = 400

const before = remembered && wantedVolume !== null ? { ...remembered, volume: wantedVolume } : remembered

export const store = createStore<PlayerData>({
  status: { loggedIn: null, ready: false, blocked: false },
  state: before,
  pending: null,
  toast: null,
  sleep: { kind: 'off' },
  // Starts with what the last session saw, so the playlists are there before Spotify has answered.
  library: rememberedLibrary ? { status: 'ready', data: rememberedLibrary } : { status: 'loading' },
  upNext: before ? before.queue.filter((track) => track.name) : [],
  remembered: before !== null,
  starting: false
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

/** @param anew work it out even if the queue is the one it was worked out from */
function upNextOf(before: PlayerData, state: PlayerState, anew = false): Track[] {
  if (!anew && before.state && before.state.queue === state.queue && before.state.contextUri === state.contextUri) return before.upNext
  // A track whose title has not arrived yet would be an empty row; it joins the list once it has one.
  const next = upcoming(state).filter((track) => track.name)
  const same = next.length === before.upNext.length && next.every((track, i) => track === before.upNext[i])
  return same ? before.upNext : next
}

/** What is playing is kept this long after it last changed, and where the track is at most this often. */
const KEEP_AFTER_MS = 1500
const KEEP_POSITION_EVERY_MS = 20_000
let keeping: ReturnType<typeof setTimeout> | undefined
let keepingFor: string | undefined
let keptTrack: string | undefined
let keptAt = 0

/** Has what is playing kept for the next start; see `remember.ts`. */
function keepForNextStart(): void {
  const uri = store.get().state?.track?.uri
  // Already on its way for this track. Starting the wait over with every report would mean never
  // getting there while reports keep coming.
  if (keeping !== undefined && uri === keepingFor) return
  clearTimeout(keeping)
  keepingFor = uri
  // A new track is kept at once; that a track has played on a little can wait.
  const wait = uri !== keptTrack ? KEEP_AFTER_MS : Math.max(KEEP_AFTER_MS, keptAt + KEEP_POSITION_EVERY_MS - Date.now())
  keeping = setTimeout(() => {
    keeping = undefined
    const { state, remembered } = store.get()
    const worth = state && !remembered ? toRemember(state, Date.now()) : null
    if (!worth) return
    keptTrack = worth.track?.uri
    keptAt = Date.now()
    save('player', worth)
  }, wait)
}

/** Whether the volume in `state` is that of this app, and not of another device that is playing. */
const ownVolume = (state: PlayerState): boolean => state.activeHere || !state.devices.some((device) => device.active)

function wantVolume(volume: number): void {
  if (volume === wantedVolume) return
  wantedVolume = volume
  // A drag changes it many times a second; what it ends on is what is kept.
  clearTimeout(volumeKeeping)
  volumeKeeping = setTimeout(() => updateSettings({ volume }), VOLUME_KEEP_AFTER_MS)
}

function volumeIsGiven(): void {
  clearTimeout(volumeSettling)
  volumeGiven = 'done'
}

/**
 * `next` with the volume this app is meant to have, for as long as the player has not taken it on yet.
 * Afterwards the other way round: what the player reports is what to have next time.
 */
function withOwnVolume(next: PlayerState): PlayerState {
  const own = ownVolume(next)
  if (volumeGiven === 'done') {
    if (!own) return next
    if (next.volume !== null) wantVolume(next.volume)
    // The player not saying how loud it is, is no reason for the slider to go away.
    return next.volume === null && wantedVolume !== null ? { ...next, volume: wantedVolume } : next
  }
  const wanted = wantedVolume!
  if (own && next.volume !== null && Math.abs(next.volume - wanted) < 0.005) {
    volumeIsGiven()
    return next
  }
  // Given even while another device plays: this app is to be as loud as it was once it takes over.
  if (volumeGiven === 'due') {
    volumeGiven = 'sent'
    const settle = (): void => {
      if (volumeGiven === 'sent') volumeSettling = setTimeout(volumeIsGiven, VOLUME_SETTLE_MS)
    }
    engine.api.setVolume(wanted, true).then(settle, volumeIsGiven)
  }
  return own ? { ...next, volume: wanted } : next
}

// What was last asked for counts as how it is until Spotify has had the time to follow: a key pressed
// again right away steps on from there, not from what Spotify still reports.
const FOLLOWS_WITHIN_MS = 2000
let askedVolume: { volume: number; at: number } | null = null
let askedPosition: { positionMs: number; at: number; trackUri: string | undefined } | null = null

const volumeNow = (): number | null => (askedVolume && Date.now() - askedVolume.at < FOLLOWS_WITHIN_MS ? askedVolume.volume : (store.get().state?.volume ?? null))

/** Jumps to a place in the track. */
export function seek(positionMs: number): void {
  askedPosition = { positionMs, at: Date.now(), trackUri: store.get().state?.track?.uri }
  run((api) => api.seek(positionMs))
}

/** Jumps ahead or, with a negative `byMs`, back. */
export function seekBy(byMs: number): void {
  const state = store.get().state
  if (!state?.track) return
  const since = askedPosition && askedPosition.trackUri === state.track.uri ? Date.now() - askedPosition.at : Infinity
  const from = since < FOLLOWS_WITHIN_MS ? askedPosition!.positionMs + (state.isPlaying ? since : 0) : positionNow()
  seek(Math.min(Math.max(from + byMs, 0), state.track.durationMs))
}

/** Louder or quieter by this much. */
export function changeVolume(by: number): void {
  const now = volumeNow()
  if (now !== null) setVolume(Math.min(1, Math.max(0, now + by)))
}

/** The volume to return to after muting. */
let beforeMute = 0.6

export function toggleMute(): void {
  const now = volumeNow()
  if (now === null) return
  if (now > 0) beforeMute = now
  setVolume(now > 0 ? 0 : beforeMute)
}

/** Sets the volume of whatever is playing. */
export function setVolume(volume: number): void {
  askedVolume = { volume, at: Date.now() }
  const state = store.get().state
  if (!state || ownVolume(state)) {
    // What the user asks for now counts, not what was kept from last time.
    volumeIsGiven()
    wantVolume(volume)
  }
  run((api) => api.setVolume(volume))
}

let boot: string | undefined

/** Takes in how the engine is doing. */
export function takeStatus(status: EngineStatus): void {
  // Spotify's page was loaded anew, and its player is at full volume again.
  if (status.boot && boot && status.boot !== boot && wantedVolume !== null) {
    clearTimeout(volumeSettling)
    volumeGiven = 'due'
  }
  boot = status.boot ?? boot
  store.set({ status })
}

// A rearranged queue is shown at once, the way it is meant to be, not after Spotify has confirmed it.
// Until then, and for a little while after, what Spotify reports may still be the old order: as long as
// the queue it reports is the one there was before, it is not shown.
/** Rearrangements sent and not answered yet. */
let arranging = 0
/** The queue as Spotify reported it before the first of them, while what is shown is the wished-for one. */
let arrangedFrom: { queue: Track[] | undefined } | null = null
let arrangedUntil: ReturnType<typeof setTimeout> | undefined
/** After Spotify has confirmed, its report of the new order has this long to arrive. */
const ARRANGED_HOLD_MS = 2000

function stopHolding(): void {
  clearTimeout(arrangedUntil)
  arrangedFrom = null
  store.set((now) => (now.state ? { upNext: upNextOf(now, now.state, true) } : {}))
}

/** Shows `shown` as what comes next, and holds it until `send` is done and Spotify reports the queue anew. */
function arrange(shown: Track[], send: (api: EngineApi) => Promise<void>, done?: string): void {
  arranging++
  clearTimeout(arrangedUntil)
  arrangedFrom ??= { queue: store.get().state?.queue }
  store.set({ upNext: shown })
  send(engine.api).then(
    () => {
      if (--arranging > 0) return
      if (done) show(done, 'info')
      arrangedUntil = setTimeout(stopHolding, ARRANGED_HOLD_MS)
    },
    (err: Error) => {
      show(err.message, 'error')
      if (--arranging === 0) stopHolding()
    }
  )
}

/** The start of the uid an entry has here until Spotify reports it with its own. */
const ADDING = 'adding:'

/** What tells the entry from the others. Spotify knows nothing of a uid made up here. */
const entryOf = (track: QueueEntry): QueueEntry => ({ uri: track.uri, uid: track.uid?.startsWith(ADDING) ? undefined : track.uid, provider: track.provider })

/** Moves an entry of what comes next so that it is the one at `to`. */
export function moveInQueue(track: Track, to: number): void {
  const shown = store.get().upNext
  // Looked up again: the queue may have moved on while the entry was being dragged.
  const from = shown.findIndex((t) => (track.uid ? t.uid === track.uid : t.uri === track.uri))
  if (from < 0 || from === to) return
  const place = placeAt(shown.filter((_, i) => i !== from).map(entryOf), to)
  if (!place) return
  arrange(moved(shown, from, to), (api) => api.queueMove(entryOf(track), place))
}

let adding = 0

/** Puts a track into the queue so that it is the one at `at` of what comes next. */
export function insertIntoQueue(track: Track, at: number): void {
  const shown = store.get().upNext
  const place = placeAt(shown.map(entryOf), at) ?? undefined
  const entry: Track = { ...track, uid: `${ADDING}${++adding}`, queued: true, provider: 'queue' }
  arrange([...shown.slice(0, at), entry, ...shown.slice(at)], (api) => api.queueInsert(track.uri, place), 'Zur Warteschlange hinzugefügt')
}

/** How many times the engine has reported; tells whether it has since a certain moment. */
let reports = 0

/** Takes in what the engine reports. */
export function takeState(reported: PlayerState): void {
  reports++
  clock = Date.now()
  const next = withOwnVolume(reported)
  store.set((now) => {
    const state = sharedState(now.state, next)
    if (arrangedFrom && arranging === 0 && state.queue !== arrangedFrom.queue) {
      // Spotify reports the queue anew: that is what is shown from now on.
      clearTimeout(arrangedUntil)
      arrangedFrom = null
    }
    const upNext = arrangedFrom ? now.upNext : upNextOf(now, state)
    return { state, upNext, remembered: false, starting: false }
  })
  syncTicking()
  keepForNextStart()
}

/** Nobody is logged in: what was remembered of the last one is not for whoever comes next. */
export function forgetRemembered(): void {
  clearTimeout(keeping)
  keeping = undefined
  store.set((now) => (now.remembered ? { state: null, upNext: [], remembered: false, starting: false } : {}))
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
  const pending = request.trackUri ?? request.contextUri
  store.set({ pending })
  engine.api.play(request).catch((err: Error) => {
    // Something else may have been asked for since, and may still be on its way.
    store.set((now) => (now.pending === pending ? { pending: null } : {}))
    show(err.message, 'error')
  })
}

/** Jumps ahead to an entry of the queue, and marks it as pending until Spotify plays it. */
export function skipTo(entry: QueueEntry): void {
  store.set({ pending: entry.uri })
  engine.api.skipTo(entryOf(entry)).catch((err: Error) => {
    store.set((now) => (now.pending === entry.uri ? { pending: null } : {}))
    show(err.message, 'error')
  })
}

/** Play/pause, shown at once instead of after Spotify's confirmation. */
export function toggle(): void {
  // Before Spotify is there nothing can play yet. The wish is passed on, where it waits for the
  // player, and what is shown says so instead of pretending. What is shown is paused, so the wish is
  // to play: should it turn out that a phone is playing all along, that is left alone.
  if (store.get().remembered) {
    if (store.get().starting) return
    store.set({ starting: true })
    engine.api.resume().catch((err: Error) => {
      store.set({ starting: false })
      show(err.message, 'error')
    })
    return
  }
  const now = Date.now()
  clock = now
  // Only what a pause changes is new; the track and the queue stay the objects they were.
  store.set(({ state }) => (state ? { state: { ...state, isPlaying: !state.isPlaying, positionMs: positionAt(state, now), at: now } } : {}))
  syncTicking()
  const reportsBefore = reports
  engine.api.toggle().catch((err: Error) => {
    show(err.message, 'error')
    // It is still as it was. If the engine has reported since, that is already shown.
    if (reports !== reportsBefore) return
    const now = Date.now()
    store.set(({ state }) => (state ? { state: { ...state, isPlaying: !state.isPlaying, positionMs: positionAt(state, now), at: now } } : {}))
    syncTicking()
  })
}

export const setSleep = (sleep: SleepTimer): void => store.set({ sleep })
