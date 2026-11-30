import { describe, expect, it } from 'vitest'
import type { Rgb } from './accent'
import { createRig, FIXTURES, type Rig, type RigFrame, type RigInput } from './rig'
import type { StageSignal } from './stage'

const PALETTE: Rgb[] = [
  { r: 255, g: 40, b: 40 },
  { r: 40, g: 255, b: 40 },
  { r: 40, g: 40, b: 255 }
]
const signal = (patch: Partial<StageSignal> = {}): StageSignal => ({ live: true, level: 0.7, bass: 0.3, mid: 0.4, high: 0.4, beat: 0, beats: 0, energy: 0.5, mood: 1, ...patch })
const input = (patch: Partial<RigInput> = {}): RigInput => ({ signal: signal(), playing: true, speaking: false, show: 'full', palette: PALETTE, ...patch })

const FRAME_MS = 16
/** Runs the desk for a while with unchanging input. */
function run(rig: Rig, what: RigInput, ms: number): RigFrame {
  let frame = rig.step(what, FRAME_MS)
  for (let t = FRAME_MS; t < ms; t += FRAME_MS) frame = rig.step(what, FRAME_MS)
  return frame
}
const brightness = (frame: RigFrame): number[] => Array.from({ length: FIXTURES }, (_, i) => frame.beams[i * 4 + 3])
const lit = (frame: RigFrame): number => brightness(frame).filter((b) => b > 0.5).length
const light = (frame: RigFrame): number => brightness(frame).reduce((a, b) => a + b, 0) + frame.wash

describe('createRig', () => {
  it('lights a quiet passage with two spots and a full one with every lamp', () => {
    expect(lit(run(createRig(), input({ signal: signal({ mood: 0 }) }), 3000))).toBe(2)
    expect(lit(run(createRig(), input({ signal: signal({ mood: 1 }) }), 3000))).toBe(6)
    expect(lit(run(createRig(), input({ signal: signal({ mood: 2 }) }), 3000))).toBe(FIXTURES)
  })

  it('shows the finished picture at once, without fading in', () => {
    const frame = createRig().step(input({ signal: signal({ mood: 2 }) }), FRAME_MS)
    expect(lit(frame)).toBe(FIXTURES)
  })

  it('turns the lamps off and the house lights on when the music stops', () => {
    const rig = createRig()
    run(rig, input({ signal: signal({ mood: 2 }) }), 2000)
    const paused = run(rig, input({ playing: false }), 4000)
    expect(Math.max(...brightness(paused))).toBeLessThan(0.01)
    expect(paused.house).toBeGreaterThan(0.99)
    expect(paused.wall).toBeCloseTo(0.5, 2)
  })

  it('uses the colours of the cover when there is something going on, and warm light when there is not', () => {
    const full = run(createRig(), input({ signal: signal({ mood: 2 }) }), 4000)
    expect(Array.from(full.colors.slice(0, 3))).toEqual([1, expect.closeTo(40 / 255, 2), expect.closeTo(40 / 255, 2)])
    expect(full.colors[3 + 1]).toBeCloseTo(1, 2)

    const calm = run(createRig(), input({ signal: signal({ mood: 0 }), palette: [{ r: 40, g: 40, b: 255 }] }), 4000)
    // Blue pulled towards amber: red comes up, blue comes down.
    expect(calm.colors[0]).toBeGreaterThan(0.5)
    expect(calm.colors[2]).toBeLessThan(0.75)
  })

  it('puts a single warm spot on someone talking', () => {
    const frame = run(createRig(), input({ speaking: true, signal: signal({ mood: 2 }) }), 4000)
    expect(lit(frame)).toBe(2)
    // The two middle lamps lean towards each other and meet in one spot.
    expect(frame.beams[4 * 4 + 1]).toBeGreaterThan(0)
    expect(frame.beams[5 * 4 + 1]).toBeLessThan(0)
    expect(frame.wash).toBeLessThan(0.01)
  })

  it('never gets past six lamps when asked for a restrained show', () => {
    expect(lit(run(createRig(), input({ show: 'subtle', signal: signal({ mood: 2 }) }), 3000))).toBe(6)
  })

  it('stands still when the show is off, whatever the music does', () => {
    const rig = createRig()
    const a = run(rig, input({ show: 'off', signal: signal({ mood: 2, beats: 3, beat: 1 }) }), 3000)
    const before = { beams: Array.from(a.beams), drift: a.drift, wash: a.wash }
    rig.cue()
    const b = run(rig, input({ show: 'off', signal: signal({ mood: 0, beats: 40, beat: 1, level: 1, bass: 1 }) }), 3000)
    expect(lit(b)).toBe(2)
    expect(b.drift).toBe(before.drift)
    expect(b.wash).toBeCloseTo(before.wash, 4)
    Array.from(b.beams).forEach((value, i) => expect(value).toBeCloseTo(before.beams[i], 4))
  })

  it('treats music it cannot hear as a quiet passage', () => {
    expect(lit(run(createRig(), input({ signal: signal({ live: false, mood: 2 }) }), 3000))).toBe(2)
  })

  it('moves the lamps on a beat', () => {
    const still = createRig()
    const moved = createRig()
    run(still, input({ signal: signal({ mood: 2 }) }), 1000)
    run(moved, input({ signal: signal({ mood: 2 }) }), 1000)
    const a = run(still, input({ signal: signal({ mood: 2 }) }), 150)
    const b = run(moved, input({ signal: signal({ mood: 2, beats: 1 }) }), 150)
    const turned = Array.from({ length: FIXTURES }, (_, i) => Math.abs(a.beams[i * 4 + 1] - b.beams[i * 4 + 1]))
    expect(Math.max(...turned)).toBeGreaterThan(0.02)
  })

  it('dips the lights for a new song and brings them back', () => {
    const rig = createRig()
    const what = input({ signal: signal({ mood: 2 }) })
    const before = light(run(rig, what, 3000))
    rig.cue()
    const dipped = light(run(rig, what, 350))
    expect(dipped).toBeLessThan(before * 0.3)
    // A second song right behind the first does not start the dip over.
    rig.cue()
    expect(light(run(rig, what, 1200))).toBeCloseTo(before, 1)
  })

  it('does not flicker, even when beats come ten times a second', () => {
    const rig = createRig()
    let beats = 0
    const trace: number[] = []
    for (let t = 0; t < 12_000; t += FRAME_MS) {
      const on = Math.floor(t / 50) % 2 === 0
      beats = Math.floor(t / 100)
      const frame = rig.step(input({ signal: signal({ mood: 2, beats, beat: on ? 1 : 0, level: on ? 1 : 0.4, bass: on ? 1 : 0 }) }), FRAME_MS)
      if (t >= 2000) trace.push(light(frame))
    }
    // A reversal is a turn from brighter to darker or back after a swing of more than a tenth.
    let reversals = 0
    let extreme = trace[0]
    let rising = true
    for (const value of trace) {
      if (rising ? value > extreme : value < extreme) extreme = value
      else if (Math.abs(value - extreme) > 0.1 * extreme) {
        reversals++
        rising = !rising
        extreme = value
      }
    }
    expect(reversals / 10).toBeLessThanOrEqual(3)
  })

  it('keeps the screen within a narrow range while music plays', () => {
    const rig = createRig()
    const walls: number[] = []
    for (let t = 0; t < 6000; t += FRAME_MS) {
      const loud = Math.floor(t / 300) % 2 === 0
      walls.push(rig.step(input({ signal: signal({ level: loud ? 1 : 0 }) }), FRAME_MS).wall)
    }
    expect(Math.min(...walls)).toBeGreaterThanOrEqual(0.72)
    expect(Math.max(...walls)).toBeLessThanOrEqual(1)
  })
})
