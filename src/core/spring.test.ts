import { describe, expect, it } from 'vitest'
import { isSettled, project, rubberband, SPRINGS, stepSpring, velocityOf, type Motion } from './spring'

function run(motion: Motion, target: number, spring = SPRINGS.smooth, seconds = 2): { max: number } {
  let max = motion.x
  for (let t = 0; t < seconds; t += 1 / 60) {
    stepSpring(motion, target, spring, 1 / 60)
    max = Math.max(max, motion.x)
  }
  return { max }
}

describe('stepSpring', () => {
  it('settles on the target without overshoot when critically damped', () => {
    const motion = { x: 0, v: 0 }
    const { max } = run(motion, 100)
    expect(isSettled(motion, 100)).toBe(true)
    expect(max).toBeLessThanOrEqual(100.01)
  })

  it('overshoots when under-damped and still settles', () => {
    const motion = { x: 0, v: 0 }
    const { max } = run(motion, 100, SPRINGS.flick)
    expect(max).toBeGreaterThan(100.5)
    expect(isSettled(motion, 100)).toBe(true)
  })

  it('continues from the current velocity when re-targeted mid-flight', () => {
    const motion = { x: 0, v: 0 }
    for (let i = 0; i < 6; i++) stepSpring(motion, 100, SPRINGS.smooth, 1 / 60)
    const before = motion.v
    expect(before).toBeGreaterThan(0)
    stepSpring(motion, 0, SPRINGS.smooth, 1 / 240)
    // Still moving forward right after the reversal: no hard stop.
    expect(motion.v).toBeGreaterThan(0)
    expect(motion.v).toBeLessThan(before)
  })

  it('survives a very long frame', () => {
    const motion = { x: 0, v: 0 }
    stepSpring(motion, 100, SPRINGS.smooth, 5)
    expect(Number.isFinite(motion.x)).toBe(true)
  })
})

describe('gesture helpers', () => {
  it('projects further for a faster flick and nowhere at rest', () => {
    expect(project(0)).toBe(0)
    expect(project(1000)).toBeCloseTo(499, 0)
    expect(project(-2000)).toBeCloseTo(-998, 0)
  })

  it('rubber-bands with growing resistance and never beyond the dimension', () => {
    const near = rubberband(50, 400)
    const far = rubberband(500, 400)
    expect(near).toBeGreaterThan(0)
    expect(near).toBeLessThan(50)
    expect(far - near).toBeLessThan(450 * 0.55)
    expect(rubberband(1e6, 400)).toBeLessThan(400)
    expect(rubberband(-50, 400)).toBeCloseTo(-near)
  })

  it('measures velocity from recent samples only', () => {
    expect(velocityOf([[0, 0], [10, 10], [20, 20]], 20)).toBeCloseTo(1000)
    expect(velocityOf([[0, 0], [500, 10]], 500)).toBe(0)
    expect(velocityOf([[5, 100]], 100)).toBe(0)
  })
})
