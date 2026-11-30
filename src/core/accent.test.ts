import { describe, expect, it } from 'vitest'
import { pickAccent, pickPalette, type Rgb } from './accent'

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

const hue = ({ r, g, b }: Rgb): number => {
  const max = Math.max(r, g, b)
  const d = max - Math.min(r, g, b)
  if (d === 0) return 0
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return (h * 60 + 360) % 360
}
const apart = (a: Rgb, b: Rgb): number => Math.abs(((hue(a) - hue(b) + 540) % 360) - 180)

describe('pickPalette', () => {
  it('starts with the accent colour', () => {
    const pixels = fill([[220, 20, 20, 60], [20, 20, 220, 30], [20, 200, 40, 10]])
    expect(pickPalette(pixels)[0]).toEqual(pickAccent(pixels))
  })

  it('takes the other colours of the picture, the larger area first', () => {
    const [, second, third] = pickPalette(fill([[220, 20, 20, 60], [20, 20, 220, 30], [20, 200, 40, 15]]))
    expect(second.b).toBeGreaterThan(second.r)
    expect(third.g).toBeGreaterThan(third.r)
  })

  it('does not take two shades of one colour for two colours', () => {
    const [a, b, c] = pickPalette(fill([[230, 30, 30, 50], [230, 80, 30, 40], [30, 30, 230, 20]]))
    expect(apart(a, b)).toBeGreaterThanOrEqual(45)
    expect(apart(a, c)).toBeGreaterThanOrEqual(20)
    expect(apart(b, c)).toBeGreaterThanOrEqual(20)
  })

  it('ignores a speck of another colour and gives a one-colour picture neighbouring hues', () => {
    const [a, b, c] = pickPalette(fill([[220, 20, 20, 990], [20, 20, 220, 2]]))
    expect(Math.abs(apart(a, b) - 40)).toBeLessThan(2)
    expect(Math.abs(apart(a, c) - 40)).toBeLessThan(2)
    expect(Math.abs(apart(b, c) - 80)).toBeLessThan(2)
  })

  it('lights a greyscale picture in whites', () => {
    const [a, warm, cool] = pickPalette(fill([[40, 40, 40, 50], [210, 210, 210, 50]]))
    expect(a).toEqual({ r: 232, g: 232, b: 240 })
    expect(warm.r).toBeGreaterThan(warm.b)
    expect(cool.b).toBeGreaterThan(cool.r)
  })
})
