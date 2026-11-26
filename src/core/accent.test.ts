import { describe, expect, it } from 'vitest'
import { pickAccent } from './accent'

const fill = (colors: [number, number, number, number][]): number[] =>
  colors.flatMap(([r, g, b, count]) => Array.from({ length: count }, () => [r, g, b, 255]).flat())

describe('pickAccent', () => {
  it('returns a neutral tone for greyscale and empty images', () => {
    const neutral = { r: 232, g: 232, b: 240 }
    expect(pickAccent(fill([[30, 30, 30, 50], [200, 200, 200, 50]]))).toEqual(neutral)
    expect(pickAccent([])).toEqual(neutral)
  })

  it('follows the dominant hue', () => {
    const red = pickAccent(fill([[220, 20, 20, 80], [20, 20, 220, 20]]))
    expect(red.r).toBeGreaterThan(red.g)
    expect(red.r).toBeGreaterThan(red.b)

    const blue = pickAccent(fill([[220, 20, 20, 20], [20, 20, 220, 80]]))
    expect(blue.b).toBeGreaterThan(blue.r)
  })

  it('prefers a small vivid area over a large dull one', () => {
    const c = pickAccent(fill([[70, 66, 62, 90], [20, 220, 60, 10]]))
    expect(c.g).toBeGreaterThan(c.r)
    expect(c.g).toBeGreaterThan(c.b)
  })

  it('lifts dark colours so they stay readable on a dark backdrop', () => {
    const c = pickAccent(fill([[60, 0, 0, 100]]))
    const lightness = (Math.max(c.r, c.g, c.b) + Math.min(c.r, c.g, c.b)) / 510
    expect(lightness).toBeCloseTo(0.66, 1)
  })

  it('averages hues across the red wrap-around instead of landing on cyan', () => {
    const c = pickAccent(fill([[255, 0, 20, 50], [255, 20, 0, 50]]))
    expect(c.r).toBeGreaterThan(200)
    expect(c.g).toBeLessThan(c.r)
  })
})
