import { describe, expect, it } from 'vitest'
import { readings } from './meter'

const sine = (freq: number, amplitude: number, seconds: number, rate = 48_000): Float32Array =>
  Float32Array.from({ length: rate * seconds }, (_, n) => amplitude * Math.sin((2 * Math.PI * freq * n) / rate))

// The same expectations as the tests of the filter bank in src-tauri/loopback/src/dsp.rs.
describe('readings', () => {
  it('gives fifty a second at any rate', () => {
    for (const rate of [44_100, 48_000, 96_000]) {
      const all = readings(sine(440, 0.5, 2, rate), rate)
      expect(all.length).toBe(100)
      expect(all[99][0]).toBe(99)
    }
  })

  it('measures a sine at its RMS', () => {
    expect(readings(sine(1000, 0.5, 1))[49][1]).toBeCloseTo(0.5 * Math.SQRT1_2, 2)
  })

  it('sorts tones into their bands', () => {
    for (const [band, freq] of [
      [2, 70],
      [3, 300],
      [4, 1200],
      [5, 8000]
    ]) {
      const last = readings(sine(freq, 0.5, 1))[49]
      for (let other = 2; other < 6; other++) {
        if (other === band) expect(last[other]).toBeGreaterThan(0.25)
        else expect(last[other]).toBeLessThan(last[band] / 3)
      }
    }
  })
})
