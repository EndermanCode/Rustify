// What the music is doing right now, for everything on screen that moves with it. The desktop shell
// listens and works it out; one loop here takes the latest once per frame and hands it to whoever
// asked. Nothing goes through React, so sixty updates a second cost no rendering.

import { useEffect, useRef } from 'react'
import type { StageSignal } from '../../core/signal'
import { listen, newSong as tellNewSong, type SignalMessage } from '../../platform/audio'
import { note } from '../../platform/log'

/** @param dt milliseconds since the frame before */
export type FrameListener = (signal: StageSignal, dt: number) => void

/**
 * What a listener needs frames for. `always`: it draws something that moves whether or not any music
 * can be heard, like the lights. `heard`: it only ever shows the music itself, like the ring round the
 * play button; while nothing is listened to there is nothing for it to show, and it is not called.
 */
export type Need = 'always' | 'heard'

/** Listening goes on for this long after nobody wants it, so that a quick pause does not restart it. */
const LINGER_MS = 2000
/** Without a frame for this long the window is hidden or minimised, and nobody sees the lights. */
const STALLED_MS = 1500
/** What the music was taken to be doing is written to the log this often, for tuning against real music. */
const REPORT_MS = 30_000

/** The flare of a pulse falls to a third in this time; the shell's `BEAT_DECAY_MS`. */
const BEAT_DECAY_MS = 200
/** The shell says when the sound has stopped. Should it fall silent itself, this long without a word counts as that. */
const UNHEARD_MS = 1500
const SILENT: StageSignal = { live: false, level: 0, bass: 0, mid: 0, high: 0, beat: 0, beats: 0, pulses: 0, tempo: 0, drops: 0, energy: 0, mood: 0 }

// The shell's latest word, and when it came.
let heard: SignalMessage | null = null
let heardAt = -Infinity
// The latest pulse: when it fell and how strong it was. The flare it sets off is worked out per frame.
let pulseAt = -Infinity
let pulseStrength = 0
// The shell counts beats, pulses and drops from when the app started; what is handed out here goes on
// from what was handed out before. Otherwise whoever counts along would take the first word after a
// break in the listening for thousands of beats at once.
let first = true
const ahead = { beats: 0, pulses: 0, drops: 0 }

function hear(message: SignalMessage): void {
  const now = performance.now()
  if (first) {
    first = false
    ahead.beats = latest.beats - message[6]
    ahead.pulses = latest.pulses - message[7]
    ahead.drops = latest.drops - message[9]
  } else if (heard && message[7] !== heard[7]) {
    pulseAt = now
    pulseStrength = message[5]
  }
  heard = message
  heardAt = now
}

/** The signal as of `now`: the shell's latest word, with the flare of the last pulse as far as it has faded. */
function sample(now: number): StageSignal {
  if (!heard) return SILENT
  return {
    live: stop !== null && heard[0] && now - heardAt < UNHEARD_MS,
    level: heard[1],
    bass: heard[2],
    mid: heard[3],
    high: heard[4],
    beat: pulseStrength * Math.exp(-(now - pulseAt) / BEAT_DECAY_MS),
    beats: heard[6] + ahead.beats,
    pulses: heard[7] + ahead.pulses,
    tempo: heard[8],
    drops: heard[9] + ahead.drops,
    energy: heard[10],
    mood: heard[11]
  }
}

const listeners = new Set<FrameListener>()
/** How many of the listeners need frames whatever happens. */
let always = 0
let running = false
let wanted = false
let stop: (() => void) | null = null
let linger: ReturnType<typeof setTimeout> | undefined
let watchdog: ReturnType<typeof setInterval> | undefined
let frame = 0
let lastFrameAt = 0
let latest: StageSignal = SILENT
let reportedAt = 0
let reported = latest

function end(): void {
  clearTimeout(linger)
  clearInterval(watchdog)
  linger = watchdog = undefined
  stop?.()
  stop = null
  first = true
}

/** Starts or stops listening to the sound, depending on whether anybody would see the result. */
function settle(): void {
  if (wanted && listeners.size > 0) {
    clearTimeout(linger)
    linger = undefined
    if (stop) return
    stop = listen(hear)
    watchdog = setInterval(() => {
      // The next frame, once the window is back, starts it again.
      if (performance.now() - lastFrameAt > STALLED_MS) end()
    }, 1000)
  } else if (stop && linger === undefined) {
    linger = setTimeout(end, LINGER_MS)
  }
}

/**
 * Whether there is anything to draw frames for. Without a listener that always needs them, that is
 * only while the music is listened to, and after that until the listeners have seen it fall silent.
 */
const framesWanted = (): boolean => always > 0 || (listeners.size > 0 && (wanted || stop !== null || latest.live))

function start(): void {
  if (running || !framesWanted()) return
  running = true
  lastFrameAt = performance.now()
  frame = requestAnimationFrame(tick)
}

function tick(): void {
  const now = performance.now()
  const dt = Math.min(now - lastFrameAt, 100)
  lastFrameAt = now
  if (wanted && !stop) settle()
  latest = sample(now)
  if (stop && now - reportedAt >= REPORT_MS) {
    const seconds = (now - reportedAt) / 1000
    if (reportedAt > 0) {
      note('show', {
        live: latest.live,
        tempo: Math.round(latest.tempo),
        beatsPerSecond: Number(((latest.beats - reported.beats) / seconds).toFixed(1)),
        pulsesPerSecond: Number(((latest.pulses - reported.pulses) / seconds).toFixed(1)),
        drops: latest.drops - reported.drops,
        mood: latest.mood,
        energy: Number(latest.energy.toFixed(2))
      })
    }
    reportedAt = now
    reported = latest
  }
  listeners.forEach((listener) => listener(latest, dt))
  if (framesWanted()) frame = requestAnimationFrame(tick)
  else running = false
}

/** Says whether there is music worth listening to: something is playing on this computer and the show is on. */
export function setListening(on: boolean): void {
  wanted = on
  settle()
  start()
}

/** Calls `listener` once per frame, for as long as its `need` says there is something to show, until what is returned is called. */
export function subscribe(listener: FrameListener, need: Need = 'always'): () => void {
  listeners.add(listener)
  if (need === 'always') always++
  settle()
  start()
  return () => {
    listeners.delete(listener)
    if (need === 'always') always--
    if (listeners.size === 0) {
      cancelAnimationFrame(frame)
      running = false
    }
    settle()
  }
}

/** A new song begins: its tempo is found afresh instead of being taken from the one before. */
export function newSong(): void {
  tellNewSong()
}

/** The signal as of the last frame. */
export const currentSignal = (): StageSignal => latest

/** Runs `listener` once per frame while the component is mounted and `active`. */
export function useStageSignal(listener: FrameListener, active = true, need: Need = 'always'): void {
  const current = useRef(listener)
  current.current = listener
  useEffect(() => (active ? subscribe((signal, dt) => current.current(signal, dt), need) : undefined), [active, need])
}
