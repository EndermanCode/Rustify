// For tests only: plays sound to a stage the way the app would, and notes what the stage made of it.

import { createStage, type StageSignal } from '../stage'
import { readings } from './meter'

export interface Heard {
  /** When each beat and each pulse was counted, in milliseconds from the start. */
  beats: number[]
  pulses: number[]
  /** The signal at the end of each second. */
  seconds: StageSignal[]
  last: StageSignal
}

/**
 * @param lost readings that never arrive, by their number
 * @param gain plays the sound louder or quieter
 */
export function listen(samples: Float32Array, { lost, gain = 1 }: { lost?(index: number): boolean; gain?: number } = {}): Heard {
  const stage = createStage()
  const heard: Heard = { beats: [], pulses: [], seconds: [], last: stage.sample(0) }
  readings(gain === 1 ? samples : samples.map((x) => x * gain)).forEach((frame, i) => {
    if (lost?.(i)) return
    const t = (i + 1) * 20
    stage.feed(frame, t)
    const now = stage.sample(t)
    if (now.beats > heard.last.beats) heard.beats.push(t)
    if (now.pulses > heard.last.pulses) heard.pulses.push(t)
    if (i % 50 === 49) heard.seconds.push(now)
    heard.last = now
  })
  return heard
}

/** The gaps between those of `times` that are at or after `from`. */
export const gaps = (times: number[], from = 0): number[] => {
  const kept = times.filter((t) => t >= from)
  return kept.slice(1).map((t, i) => t - kept[i])
}

export const mean = (values: number[]): number => values.reduce((a, b) => a + b, 0) / values.length

export const spread = (values: number[]): number => {
  const m = mean(values)
  return Math.sqrt(mean(values.map((v) => (v - m) ** 2)))
}
