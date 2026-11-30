// What the stage makes of different kinds of music. The music is made up (see testing/synth.ts), but it
// is sound, run through the same filters as in the app, so these tests stand for what a listener sees.

import { describe, expect, it } from 'vitest'
import { gaps, listen, mean, spread } from './testing/listen'
import { breakbeat, house, pad, rumble, scattered, sequence, silence, wall, type WallOptions } from './testing/synth'

/** Rendering sound takes a moment. */
const SLOW = { timeout: 30_000 }
/** Where the first kick of the made-up music falls, in milliseconds. */
const FIRST_KICK = 7

/** How far each beat is from the nearest kick; negative is early. */
const offsets = (beats: number[], bpm: number): number[] => {
  const period = 60_000 / bpm
  return beats.map((t) => {
    const late = (((t - FIRST_KICK) % period) + period) % period
    return late > period / 2 ? late - period : late
  })
}

describe('hard techno: a kick whose bass never lets up', () => {
  for (const bpm of [150, 175, 190, 210]) {
    it(`keeps time at ${bpm} BPM`, SLOW, () => {
      const heard = listen(wall(bpm, 16))
      const period = 60_000 / bpm
      expect(Math.abs(heard.seconds[5].tempo - bpm)).toBeLessThan(1.5)
      expect(Math.abs(heard.last.tempo - bpm)).toBeLessThan(1.5)
      // Over the last eight seconds: every beat, evenly, and on the kick.
      const late = heard.beats.filter((t) => t >= 8000)
      expect(Math.abs(late.length - 8000 / period)).toBeLessThanOrEqual(1)
      expect(spread(gaps(late))).toBeLessThanOrEqual(12)
      expect(Math.max(...gaps(late))).toBeLessThanOrEqual(period + 25)
      const off = mean(offsets(late, bpm))
      expect(off).toBeGreaterThan(-30)
      expect(off).toBeLessThan(35)
      // And it does not wait for the tempo to be found: there are beats from the first bar.
      expect(heard.beats.filter((t) => t < 4000).length).toBeGreaterThanOrEqual(0.8 * (4000 / period))
    })

    it(`is at full mood within six seconds at ${bpm} BPM`, SLOW, () => {
      const heard = listen(wall(bpm, 8))
      expect(heard.seconds[5].mood).toBe(2)
      expect(heard.last.mood).toBe(2)
    })
  }

  const hard: [string, number, WallOptions][] = [
    ['with a lead and noise over it', 190, { masked: true }],
    ['with a kick that has hardly any attack', 180, { soft: true }],
    ['with fizz and a ride on top', 200, { bright: true }]
  ]
  for (const [name, bpm, options] of hard) {
    it(`still finds every beat ${name}`, SLOW, () => {
      const heard = listen(wall(bpm, 16, options))
      const late = heard.beats.filter((t) => t >= 8000)
      expect(Math.abs(heard.last.tempo - bpm)).toBeLessThan(1.5)
      expect(Math.abs(late.length - (8000 * bpm) / 60_000)).toBeLessThanOrEqual(1)
      expect(heard.last.mood).toBe(2)
    })
  }

  it('flashes on every beat up to 175 BPM and on every second one above', SLOW, () => {
    const even = (bpm: number): number => mean(gaps(listen(wall(bpm, 14)).pulses, 7000))
    expect(even(150)).toBeCloseTo(400, -1)
    expect(even(175)).toBeCloseTo(343, -1)
    expect(even(190)).toBeCloseTo(632, -1)
    expect(even(210)).toBeCloseTo(571, -1)
  })

  it('never flashes more than three times a second', SLOW, () => {
    for (const sound of [wall(175, 14), wall(210, 14), wall(190, 14, { masked: true }), sequence(wall(150, 8), wall(200, 8)), scattered(14), breakbeat(174, 14)]) {
      expect(Math.min(...gaps(listen(sound).pulses))).toBeGreaterThanOrEqual(320)
    }
  })

  it('reads the same at any volume', SLOW, () => {
    const sound = wall(190, 12)
    const loud = listen(sound)
    const quiet = listen(sound, { gain: 0.02 })
    expect(quiet.beats).toEqual(loud.beats)
    expect(quiet.last.mood).toBe(loud.last.mood)
  })

  it('copes with readings that go missing', SLOW, () => {
    const heard = listen(wall(190, 16), { lost: (i) => i % 7 === 3 })
    expect(Math.abs(heard.last.tempo - 190)).toBeLessThan(1.5)
    expect(Math.abs(heard.beats.filter((t) => t >= 8000).length - 25)).toBeLessThanOrEqual(2)
  })

  it('follows a change of tempo in the middle of the music within eight seconds', SLOW, () => {
    const heard = listen(sequence(wall(150, 12), wall(200, 9)))
    expect(Math.abs(heard.seconds[11].tempo - 150)).toBeLessThan(1.5)
    expect(Math.abs(heard.seconds[19].tempo - 200)).toBeLessThan(1.5)
    // On the way there it lets go of the old tempo rather than beating it against the music for long,
    // and beats keep coming throughout.
    for (const second of [16, 17, 18]) expect([0, 100, 200].some((bpm) => Math.abs(heard.seconds[second].tempo - bpm) < 1.5)).toBe(true)
    for (let second = 12; second < 21; second++) expect(heard.beats.filter((t) => t >= second * 1000 && t < (second + 1) * 1000).length).toBeGreaterThanOrEqual(1)
  })
})

describe('other music', () => {
  it('keeps time with a house beat and is at full mood', SLOW, () => {
    const heard = listen(house(124, 16))
    expect(Math.abs(heard.last.tempo - 124)).toBeLessThan(1.5)
    expect(spread(gaps(heard.beats, 8000))).toBeLessThanOrEqual(12)
    expect(heard.seconds[7].mood).toBe(2)
  })

  it('does not take a slow beat with a bass note between the kicks for twice the tempo', SLOW, () => {
    expect(Math.abs(listen(house(100, 16)).last.tempo - 100)).toBeLessThan(1.5)
  })

  it('finds a steady pulse in a breakbeat, at its tempo or half of it', SLOW, () => {
    const heard = listen(breakbeat(174, 16))
    expect([87, 174].some((bpm) => Math.abs(heard.last.tempo - bpm) < 2)).toBe(true)
    expect(spread(gaps(heard.beats, 8000))).toBeLessThanOrEqual(20)
  })

  it('finds no beat in held chords and stays calm', SLOW, () => {
    const heard = listen(pad(20))
    // The chord setting in is a moment that stands out; after that nothing does.
    expect(heard.beats.filter((t) => t > 500)).toEqual([])
    expect(heard.last.drops).toBe(0)
    expect(heard.seconds.every((s) => s.mood === 0)).toBe(true)
  })

  it('finds no tempo in noise', SLOW, () => {
    const heard = listen(rumble(20))
    expect(heard.seconds.every((s) => s.tempo === 0)).toBe(true)
    expect(heard.beats.length).toBeLessThanOrEqual(2)
  })

  it('counts hits that come at no tempo one by one, and takes none of them for a drop', SLOW, () => {
    const heard = listen(scattered(20))
    expect(heard.seconds.every((s) => s.tempo === 0)).toBe(true)
    expect(heard.beats.length).toBeGreaterThan(20)
    expect(heard.last.drops).toBe(0)
  })
})

describe('when the beat goes away and comes back', () => {
  it('stops with the kick, calms down, and is back on the first beat with a drop', SLOW, () => {
    const heard = listen(sequence(wall(190, 12), pad(8), wall(190, 8)))
    // A beat or two more than there were, at most; then none until the kick returns.
    expect(heard.beats.filter((t) => t > 12_050 && t < 20_000).length).toBeLessThanOrEqual(3)
    expect(heard.beats.filter((t) => t > 13_500 && t < 20_000)).toEqual([])
    expect(heard.seconds[19].mood).toBe(0)
    expect(heard.beats.find((t) => t >= 20_000)! - 20_000).toBeLessThanOrEqual(60)
    expect(heard.last.drops).toBe(1)
    expect(heard.seconds[21].mood).toBe(2)
    // After the return every beat again.
    expect(Math.abs(heard.beats.filter((t) => t >= 22_000).length - 19)).toBeLessThanOrEqual(1)
  })

  it('takes the kick coming back after a moment of silence for a drop', SLOW, () => {
    const heard = listen(sequence(wall(190, 12), silence(0.4), wall(190, 8)))
    expect(heard.seconds[11].drops).toBe(0)
    expect(heard.last.drops).toBe(1)
    expect(heard.beats.find((t) => t >= 12_400)! - 12_400).toBeLessThanOrEqual(60)
  })

  it('finds no drop in a wall that just keeps going', SLOW, () => {
    expect(listen(wall(190, 30)).last.drops).toBe(0)
  })
})
