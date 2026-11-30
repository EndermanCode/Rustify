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

/**
 * A song that is quiet for a while and then has a beat, over and over. `?energy=calm` and `?energy=loud`
 * keep it in one of the two, `?noaudio` gives no readings at all.
 */
function mockFrame(seq: number, fixed: string | null): AudioFrame {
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
