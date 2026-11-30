import { describe, expect, it } from 'vitest'
import { createGrid, type Grid } from './tempo'

/** Strengths with a hit every `period` hops; in between there is next to nothing. */
const hits =
  (period: number, strength = 15) =>
  (hop: number): number =>
    hop % period < 1 ? strength : 0.3

/** Runs the grid over `hops` readings and returns the hops on which it ticked. */
function run(grid: Grid, strengthAt: (hop: number) => number, hops: number, from = 0): number[] {
  const ticks: number[] = []
  for (let hop = from; hop < from + hops; hop++) if (grid.step(strengthAt(hop), false)) ticks.push(hop)
  return ticks
}

describe('createGrid', () => {
  it('finds the tempo of evenly spaced hits', () => {
    for (const period of [15, 16.5, 20, 24.2, 30]) {
      const grid = createGrid()
      run(grid, hits(period), 400)
      expect(grid.locked).toBe(true)
      expect(grid.period).toBeCloseTo(period, 0)
      expect(grid.bpm).toBeCloseTo(3000 / period, -1)
    }
  })

  it('ticks once per hit, and close to it', () => {
    const grid = createGrid()
    run(grid, hits(16), 400)
    const ticks = run(grid, hits(16), 320, 400)
    expect(ticks.length).toBe(20)
    for (const tick of ticks) {
      const late = tick % 16
      expect(Math.min(late, 16 - late)).toBeLessThanOrEqual(2)
    }
  })

  it('goes for the beat, not for every second one', () => {
    const grid = createGrid()
    run(grid, hits(15), 400)
    expect(grid.period).toBeCloseTo(15, 0)
  })

  it('keeps the slower tempo where every second hit is a weaker one of another kind', () => {
    const grid = createGrid()
    // Strong hits every 30 hops with a weak one halfway: a kick and an offbeat note.
    run(grid, (hop) => (hop % 30 < 1 ? 15 : hop % 30 === 15 ? 4 : 0.3), 500)
    expect(grid.period).toBeCloseTo(30, 0)
  })

  it('finds no tempo in strengths without a pattern', () => {
    const grid = createGrid()
    let state = 1
    const random = (): number => (state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0) / 4_294_967_296
    const ticks = run(grid, () => (random() < 0.06 ? 5 + 15 * random() : random()), 1000)
    expect(grid.locked).toBe(false)
    expect(ticks).toEqual([])
    expect(grid.bpm).toBe(0)
  })

  it('goes on ticking through a few missing hits', () => {
    const grid = createGrid()
    run(grid, hits(16), 400)
    // Two bars in which the hits are a tenth as strong.
    const ticks = run(grid, (hop) => hits(16, hop < 464 ? 1.5 : 15)(hop), 160, 400)
    expect(ticks.length).toBeGreaterThanOrEqual(9)
  })

  it('falls silent when the hits stop, and is in step again when told of a new one', () => {
    const grid = createGrid()
    run(grid, hits(16), 600)
    const after = run(grid, () => 0.05, 300, 600)
    // A bar or two more, then nothing.
    expect(after.filter((hop) => hop > 680)).toEqual([])
    expect(grid.driving).toBe(false)
    grid.anchor()
    const back = run(grid, (hop) => hits(16)(hop - 900), 200, 900)
    expect(grid.driving).toBe(true)
    expect(back.length).toBeGreaterThanOrEqual(10)
  })

  it('counts near silence as the beat being gone', () => {
    const grid = createGrid()
    run(grid, hits(16), 400)
    let ticks = 0
    for (let hop = 400; hop < 460; hop++) if (grid.step(0, true)) ticks++
    expect(ticks).toBeLessThanOrEqual(1)
    expect(grid.driving).toBe(false)
  })

  it('forgets everything when reset', () => {
    const grid = createGrid()
    run(grid, hits(16), 400)
    grid.reset()
    expect(grid.locked).toBe(false)
    expect(run(grid, hits(16), 90)).toEqual([])
  })
})
