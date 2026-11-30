// What the music is doing right now, for everything on screen that moves with it. One loop reads it
// once per frame and hands it to whoever asked; nothing here goes through React, so sixty updates a
// second cost no rendering.

import { useEffect, useRef } from 'react'
import { createStage, type StageSignal } from '../../core/stage'
import { listen } from '../../platform/audio'
import { note } from '../../platform/log'

/** @param dt milliseconds since the frame before */
export type FrameListener = (signal: StageSignal, dt: number) => void

/** Listening goes on for this long after nobody wants it, so that a quick pause does not restart it. */
const LINGER_MS = 2000
/** Without a frame for this long the window is hidden or minimised, and nobody sees the lights. */
const STALLED_MS = 1500
/** What the music was taken to be doing is written to the log this often, for tuning against real music. */
const REPORT_MS = 30_000

const stage = createStage()
const listeners = new Set<FrameListener>()
let wanted = false
let stop: (() => void) | null = null
let linger: ReturnType<typeof setTimeout> | undefined
let watchdog: ReturnType<typeof setInterval> | undefined
let frame = 0
let lastFrameAt = 0
let latest: StageSignal = stage.sample(0)
let reportedAt = 0
let reported = latest

function end(): void {
  clearTimeout(linger)
  clearInterval(watchdog)
  linger = watchdog = undefined
  stop?.()
  stop = null
}

/** Starts or stops listening to the sound, depending on whether anybody would see the result. */
function settle(): void {
  if (wanted && listeners.size > 0) {
    clearTimeout(linger)
    linger = undefined
    if (stop) return
    stop = listen((reading) => stage.feed(reading, performance.now()))
    watchdog = setInterval(() => {
      // The next frame, once the window is back, starts it again.
      if (performance.now() - lastFrameAt > STALLED_MS) end()
    }, 1000)
  } else if (stop && linger === undefined) {
    linger = setTimeout(end, LINGER_MS)
  }
}

function tick(): void {
  const now = performance.now()
  const dt = Math.min(now - lastFrameAt, 100)
  lastFrameAt = now
  if (wanted && !stop) settle()
  latest = stage.sample(now)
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
  frame = requestAnimationFrame(tick)
}

/** Says whether there is music worth listening to: something is playing on this computer and the show is on. */
export function setListening(on: boolean): void {
  wanted = on
  settle()
}

/** Calls `listener` once per frame until what is returned is called. */
export function subscribe(listener: FrameListener): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    lastFrameAt = performance.now()
    frame = requestAnimationFrame(tick)
  }
  settle()
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) cancelAnimationFrame(frame)
    settle()
  }
}

/** A new song begins: its tempo is found afresh instead of being taken from the one before. */
export function newSong(): void {
  stage.newSong()
}

/** The signal as of the last frame. */
export const currentSignal = (): StageSignal => latest

/** Runs `listener` once per frame while the component is mounted and `active`. */
export function useStageSignal(listener: FrameListener, active = true): void {
  const current = useRef(listener)
  current.current = listener
  useEffect(() => (active ? subscribe((signal, dt) => current.current(signal, dt)) : undefined), [active])
}
