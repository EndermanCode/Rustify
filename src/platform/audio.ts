// Where the news of what the music is doing comes from: the desktop shell, which listens to what the
// computer plays and works it out, or a made-up song when the UI runs in a plain browser.

import { Channel, invoke } from '@tauri-apps/api/core'
import type { Mood } from '../core/signal'

/**
 * What the music is doing, as the shell sends it, up to fifty times a second. `pulse` is how strong
 * the latest pulse was; when `pulses` goes up, it has just fallen.
 */
export type SignalMessage = readonly [live: boolean, level: number, bass: number, mid: number, high: number, pulse: number, beats: number, pulses: number, tempo: number, drops: number, energy: number, mood: Mood]

/** Starts listening and hands every message to `onSignal`; calling what it returns stops it again. */
export type Listen = (onSignal: (message: SignalMessage) => void) => () => void

const NATIVE = '__TAURI_INTERNALS__' in window

const listenNative: Listen = (onSignal) => {
  const channel = new Channel<SignalMessage>(onSignal)
  // Without the sound the lights fall back to a quiet show of their own; nothing to tell the user.
  invoke('audio_start', { onSignal: channel }).catch(() => {})
  return () => {
    channel.onmessage = () => {}
    invoke('audio_stop').catch(() => {})
  }
}

const HOP_MS = 20
const BEAT_MS = 484
const CALM_MS = 12_000
const LOUD_MS = 20_000
const WALL_BEAT_MS = 300

/**
 * A song that is quiet for a while and then has a beat, over and over, as the shell would report it.
 * `?energy=calm` and `?energy=loud` keep it in one of the two, `?energy=wall` plays hard techno at 200
 * BPM, where only every second beat is one to flash on; `?noaudio` gives nothing at all.
 *
 * This is not the detection at work, only something for the lights to follow: the detection itself is
 * in the shell and is tested there.
 */
function madeUpSong(fixed: string | null): (ms: number) => SignalMessage {
  let beats = 0
  let pulses = 0
  let drops = 0
  let wasLoud = false
  let lastBeat = -1
  return (ms) => {
    const wall = fixed === 'wall'
    const loud = wall || (fixed ? fixed === 'loud' : ms % (CALM_MS + LOUD_MS) >= CALM_MS)
    const sway = Math.sin(ms / 900)
    if (!loud) {
      wasLoud = false
      return [true, 0.45 + 0.05 * sway, 0.2, 0.4 + 0.1 * sway, 0.1, 0, beats, pulses, 0, drops, 0.2, 0]
    }
    const period = wall ? WALL_BEAT_MS : BEAT_MS
    const beat = Math.floor(ms / period)
    const sinceBeat = ms - beat * period
    if (beat !== lastBeat) {
      lastBeat = beat
      beats++
      if (!wall || beat % 2 === 0) pulses++
      // The music coming back in after the quiet stretch is a drop.
      if (!wasLoud && !fixed) drops++
    }
    wasLoud = true
    const kick = Math.exp(-sinceBeat / 60)
    return [true, 0.75 + 0.2 * kick, wall ? 0.8 : 0.35 + 0.6 * kick, 0.55, 0.3 + 0.5 * Math.exp(-((sinceBeat + period / 2) % period) / 40), 0.9, beats, pulses, 60_000 / period, drops, wall ? 0.95 : 0.8, 2]
  }
}

const listenMock: Listen = (onSignal) => {
  const params = new URLSearchParams(location.search)
  if (params.has('noaudio')) return () => {}
  const song = madeUpSong(params.get('energy'))
  const started = performance.now()
  let sent = 0
  const timer = setInterval(() => {
    // By the clock rather than by the timer, which a browser slows down in a background tab.
    const due = Math.floor((performance.now() - started) / HOP_MS)
    for (sent = Math.max(sent, due - 10); sent < due; sent++) onSignal(song(sent * HOP_MS))
  }, HOP_MS)
  return () => clearInterval(timer)
}

export const listen: Listen = NATIVE ? listenNative : listenMock

/** A new song begins: whatever tempo the last one had is no guide to this one. */
export function newSong(): void {
  if (NATIVE) invoke('audio_new_song').catch(() => {})
}
