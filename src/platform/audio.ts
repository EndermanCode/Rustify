// Where the readings of the sound come from: the desktop shell, which listens to what the computer
// plays, or a made-up song when the UI runs in a plain browser.

import { Channel, invoke } from '@tauri-apps/api/core'
import type { AudioFrame } from '../core/stage'

/** Starts listening and hands every reading to `onFrame`; calling what it returns stops it again. */
export type Listen = (onFrame: (frame: AudioFrame) => void) => () => void

const listenNative: Listen = (onFrame) => {
  const channel = new Channel<number[]>(onFrame)
  // Without the sound the lights fall back to a quiet show of their own; nothing to tell the user.
  invoke('audio_start', { onFrame: channel }).catch(() => {})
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
 * Hard techno at 200 BPM, as its readings come out of the filters: the bass never lets up and even dips
 * on the kick, which shows in the bands above it instead.
 */
function wallFrame(seq: number): AudioFrame {
  const k = (seq * HOP_MS) % WALL_BEAT_MS
  const off = (seq * HOP_MS + WALL_BEAT_MS / 2) % WALL_BEAT_MS
  return [seq, 0.5, 0.45 * (1 - 0.4 * Math.exp(-k / 25)), 0.145 + 0.3 * Math.exp(-k / 30), 0.031 + 0.17 * Math.exp(-k / 22), 0.003 + 0.07 * Math.exp(-k / 8) + 0.05 * Math.exp(-off / 25)]
}

/**
 * A song that is quiet for a while and then has a beat, over and over. `?energy=calm` and `?energy=loud`
 * keep it in one of the two, `?energy=wall` plays hard techno, `?noaudio` gives no readings at all.
 */
function mockFrame(seq: number, fixed: string | null): AudioFrame {
  if (fixed === 'wall') return wallFrame(seq)
  const t = seq * HOP_MS
  const loud = fixed ? fixed === 'loud' : t % (CALM_MS + LOUD_MS) >= CALM_MS
  const sway = Math.sin(t / 900)
  const bass = loud ? 0.012 + 0.16 * Math.exp(-(t % BEAT_MS) / 60) : 0.006
  const lowMid = loud ? 0.02 : 0.026 * (1 + 0.3 * sway)
  const mid = loud ? 0.022 + 0.01 * sway : 0.014
  const high = loud ? 0.006 + 0.03 * Math.exp(-((t + BEAT_MS / 2) % (BEAT_MS / 2)) / 30) : 0.001
  return [seq, Math.hypot(bass, lowMid, mid, high), bass, lowMid, mid, high]
}

const listenMock: Listen = (onFrame) => {
  const params = new URLSearchParams(location.search)
  if (params.has('noaudio')) return () => {}
  const fixed = params.get('energy')
  const started = performance.now()
  let sent = 0
  const timer = setInterval(() => {
    // By the clock rather than by the timer, which a browser slows down in a background tab.
    const due = Math.floor((performance.now() - started) / HOP_MS)
    for (sent = Math.max(sent, due - 10); sent < due; sent++) onFrame(mockFrame(sent, fixed))
  }, HOP_MS)
  return () => clearInterval(timer)
}

export const listen: Listen = '__TAURI_INTERNALS__' in window ? listenNative : listenMock
