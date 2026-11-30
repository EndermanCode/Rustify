import { describe, expect, it } from 'vitest'
import { createStage, type AudioFrame, type Stage } from './stage'

interface Sound {
  bass?: number
  lowMid?: number
  mid?: number
  high?: number
}

const frame = (seq: number, { bass = 0, lowMid = 0, mid = 0, high = 0 }: Sound, gain = 1): AudioFrame => [
  seq,
  Math.hypot(bass, lowMid, mid, high) * gain,
  bass * gain,
  lowMid * gain,
  mid * gain,
  high * gain
]

/** A kick drum every `periodMs`, over a steady bed of mids. */
const kicks =
  (periodMs: number, extra: Sound = {}) =>
  (ms: number): Sound => ({ bass: 0.02 + 0.3 * Math.exp(-(ms % periodMs) / 60), mid: 0.03, ...extra })

const pad = (): Sound => ({ lowMid: 0.08, mid: 0.04, high: 0.002 })

/** Plays `sound` for `seconds`, one reading every 20 ms, and returns the stage as it stands afterwards. */
function play(stage: Stage, sound: (ms: number) => Sound, seconds: number, { from = 0, gain = 1 } = {}): number {
  const start = from / 20
  const end = start + seconds * 50
  for (let i = start; i < end; i++) stage.feed(frame(i, sound(i * 20), gain), i * 20)
  return end * 20
}

describe('createStage', () => {
  it('stays dark in silence and ignores noise below the gate', () => {
    const stage = createStage()
    play(stage, () => ({ mid: 1e-5 }), 5)
    const s = stage.sample(5000)
    expect(s.level).toBe(0)
    expect(s.beats).toBe(0)
    expect(s.mood).toBe(0)
  })

  it('reads the same at any volume', () => {
    const loud = createStage()
    const quiet = createStage()
    play(loud, kicks(500, { high: 0.02 }), 10)
    play(quiet, kicks(500, { high: 0.02 }), 10, { gain: 0.02 })
    const a = loud.sample(10_000)
    const b = quiet.sample(10_000)
    expect(b.beats).toBe(a.beats)
    expect(b.level).toBeCloseTo(a.level, 5)
    expect(b.energy).toBeCloseTo(a.energy, 5)
  })

  it('finds the beats of a steady kick drum', () => {
    const stage = createStage()
    play(stage, kicks(500), 10)
    const { beats } = stage.sample(10_000)
    expect(beats).toBeGreaterThanOrEqual(18)
    expect(beats).toBeLessThanOrEqual(21)
  })

  it('never pulses more than three times a second, however fast the music', () => {
    const stage = createStage()
    play(stage, kicks(200), 10)
    expect(stage.sample(10_000).beats).toBeLessThanOrEqual(30)
  })

  it('lets a beat flare up and die away', () => {
    const stage = createStage()
    const end = play(stage, kicks(500), 4.02)
    const justAfter = stage.sample(end).beat
    expect(justAfter).toBeGreaterThan(0.4)
    expect(stage.sample(end + 400).beat).toBeLessThan(justAfter / 4)
  })

  it('reads a steady dark pad as calm and a busy bright beat as full', () => {
    const calm = createStage()
    play(calm, pad, 20)
    expect(calm.sample(20_000).mood).toBe(0)

    const full = createStage()
    play(full, kicks(460, { high: 0.06 }), 20)
    expect(full.sample(20_000).mood).toBe(2)
  })

  it('comes down for a quiet passage and back up after it, without flapping', () => {
    const stage = createStage()
    const loud = kicks(460, { high: 0.06 })
    const moods: number[] = []
    let t = 0
    // Twenty seconds each, looking at the mood twice a second.
    const section = (sound: (ms: number) => Sound, gain: number): void => {
      for (let i = 0; i < 1000; i++, t += 20) {
        stage.feed(frame(t / 20, sound(t), gain), t)
        if (i % 25 === 0) moods.push(stage.sample(t).mood)
      }
    }
    section(loud, 1)
    expect(stage.sample(t).mood).toBe(2)
    section(pad, 0.18)
    expect(stage.sample(t).mood).toBe(0)
    section(loud, 1)
    expect(stage.sample(t).mood).toBe(2)
    // Up two steps, down two, up two again: six changes, none of them taken back.
    expect(moods.filter((m, i) => i > 0 && m !== moods[i - 1]).length).toBe(6)
  })

  it('gives the same result whether readings arrive evenly or in bursts', () => {
    const even = createStage()
    const bursty = createStage()
    const sound = kicks(500, { high: 0.03 })
    for (let i = 0; i < 500; i++) {
      even.feed(frame(i, sound(i * 20)), i * 20)
      // Five readings at once, every 100 ms.
      bursty.feed(frame(i, sound(i * 20)), Math.floor(i / 5) * 100 + 80)
    }
    const a = even.sample(10_000)
    const b = bursty.sample(10_000)
    expect(b.beats).toBe(a.beats)
    expect(b.energy).toBeCloseTo(a.energy, 6)
    expect(b.level).toBeCloseTo(a.level, 6)
  })

  it('lets everything die away when the readings stop', () => {
    const stage = createStage()
    const end = play(stage, kicks(500, { high: 0.05 }), 10)
    const before = stage.sample(end)
    expect(before.live).toBe(true)
    expect(before.level).toBeGreaterThan(0.3)
    let last = before
    for (let t = end + 16; t <= end + 12_000; t += 16) last = stage.sample(t)
    expect(last.live).toBe(false)
    expect(last.level).toBeLessThan(0.01)
    expect(last.energy).toBeLessThan(0.05)
    expect(last.mood).toBe(0)
  })

  it('counts a skipped reading as time that passed', () => {
    const whole = createStage()
    const gappy = createStage()
    const sound = kicks(500)
    for (let i = 0; i < 500; i++) {
      whole.feed(frame(i, sound(i * 20)), i * 20)
      if (i % 7 !== 3) gappy.feed(frame(i, sound(i * 20)), i * 20)
    }
    expect(Math.abs(gappy.sample(10_000).beats - whole.sample(10_000).beats)).toBeLessThanOrEqual(3)
  })
})
