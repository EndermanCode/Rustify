// For tests only: made-up music as actual sound, close enough to the real thing in the ways that matter
// to a beat detector. Everything is repeatable; the noise comes from a fixed sequence.

export const SAMPLE_RATE = 48_000

/** Where the first beat falls, so that beats do not happen to line up with the edges of the readings. */
const START = 0.007

/** Noise that is the same on every run. */
function noiseSource(seed = 1): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    return state / 2_147_483_648 - 1
  }
}

/** Seconds since the latest of something that happens every `period` seconds, first at `first`; negative before that. */
const since = (t: number, period: number, first: number): number => (t < first ? -1 : (t - first) % period)

type Voice = (t: number, n: number) => number

function render(seconds: number, voice: Voice): Float32Array {
  const out = new Float32Array(Math.round(seconds * SAMPLE_RATE))
  for (let n = 0; n < out.length; n++) out[n] = voice(n / SAMPLE_RATE, n)
  return out
}

/** One piece after the other. */
export function sequence(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

export const silence = (seconds: number): Float32Array => new Float32Array(Math.round(seconds * SAMPLE_RATE))

export interface WallOptions {
  /** Fizz on top of the kick and a ride cymbal throughout. */
  bright?: boolean
  /** A loud lead synth and noise over everything, burying the kick. */
  masked?: boolean
  /** A kick with hardly any attack: little pitch sweep, no click. */
  soft?: boolean
}

/**
 * Hardtekk: a distorted kick on every beat whose tail lasts until the next one, so that the bass never
 * lets up, and a hi-hat between the beats.
 */
export function wall(bpm: number, seconds: number, { bright, masked, soft }: WallOptions = {}): Float32Array {
  const period = 60 / bpm
  const noise = noiseSource()
  let phase = 0
  let last = 0
  let saw = 0
  return render(seconds, (t) => {
    const k = since(t, period, START)
    const white = noise()
    const hiss = white - last
    last = white
    let kick = 0
    if (k >= 0) {
      if (k < 1 / SAMPLE_RATE) phase = 0
      phase += (2 * Math.PI * (52 + (soft ? 60 : 330) * Math.exp(-k / 0.018))) / SAMPLE_RATE
      kick = Math.tanh(8 * Math.exp(-k / 0.6) * Math.sin(phase)) + (!soft && k < 0.003 ? 0.6 * white : 0)
    }
    const h = since(t, period, START + period / 2)
    let sum = 0.8 * kick + (h >= 0 ? 0.25 * hiss * Math.exp(-h / 0.025) : 0)
    if (bright) sum += 0.15 * hiss * Math.abs(Math.sin(phase)) + 0.03 * hiss
    if (masked) {
      saw = (saw + (700 + 200 * Math.sin(2 * Math.PI * 0.3 * t)) / SAMPLE_RATE) % 1
      sum += 0.6 * (2 * saw - 1) + 0.15 * white
    }
    return 0.7 * Math.tanh(1.2 * sum)
  })
}

/** House: a round kick on every beat, a hat and a bass note between the beats, a clap on two and four, chords. */
export function house(bpm: number, seconds: number): Float32Array {
  const period = 60 / bpm
  const noise = noiseSource(7)
  let phase = 0
  let last = 0
  return render(seconds, (t) => {
    const k = since(t, period, START)
    const white = noise()
    const hiss = white - last
    last = white
    let sum = 0
    if (k >= 0) {
      if (k < 1 / SAMPLE_RATE) phase = 0
      phase += (2 * Math.PI * (48 + 110 * Math.exp(-k / 0.03))) / SAMPLE_RATE
      sum += 0.9 * Math.exp(-k / 0.12) * Math.sin(phase)
    }
    const off = since(t, period, START + period / 2)
    if (off >= 0) sum += 0.18 * hiss * Math.exp(-off / 0.03) + 0.35 * Math.exp(-off / 0.15) * Math.sin(2 * Math.PI * 55 * off)
    const clap = since(t, 2 * period, START + period)
    if (clap >= 0) sum += 0.3 * white * Math.exp(-clap / 0.06)
    for (const f of [220, 277.2, 329.6]) sum += 0.05 * Math.sin(2 * Math.PI * f * t)
    return 0.8 * Math.tanh(sum)
  })
}

/** A breakbeat: kicks on one and the "and" of three, snares on two and four, hats on every eighth, a growling bass. */
export function breakbeat(bpm: number, seconds: number): Float32Array {
  const period = 60 / bpm
  const bar = 4 * period
  const noise = noiseSource(3)
  let last = 0
  const kickAt = (k: number): number => (k < 0 ? 0 : 0.9 * Math.exp(-k / 0.1) * Math.sin(2 * Math.PI * (50 * k + (110 * 0.03) * (1 - Math.exp(-k / 0.03)))))
  return render(seconds, (t) => {
    const white = noise()
    const hiss = white - last
    last = white
    let sum = kickAt(since(t, bar, START)) + kickAt(since(t, bar, START + 2.5 * period))
    const snare = since(t, 2 * period, START + period)
    if (snare >= 0) sum += Math.exp(-snare / 0.07) * (0.5 * white + 0.3 * Math.sin(2 * Math.PI * 200 * snare))
    const hat = since(t, period / 2, START)
    if (hat >= 0) sum += 0.12 * hiss * Math.exp(-hat / 0.02)
    sum += 0.3 * Math.tanh(3 * Math.sin(2 * Math.PI * 55 * t) + Math.sin(2 * Math.PI * 55.55 * t))
    return 0.8 * Math.tanh(sum)
  })
}

/** Held chords with slightly detuned notes, which swell and fade against each other but have no beat. */
export function pad(seconds: number): Float32Array {
  const notes = [130.8, 164.8, 196, 261.6, 329.6, 392, 131.5, 197]
  return render(seconds, (t) => {
    let sum = 0
    for (const f of notes) sum += Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(4 * Math.PI * f * t) + 0.1 * Math.sin(6 * Math.PI * f * t)
    return 0.04 * sum
  })
}

/** Rumbling noise: sound without any pattern in it. */
export function rumble(seconds: number): Float32Array {
  const noise = noiseSource(11)
  let low = 0
  return render(seconds, () => {
    low += 0.1 * (noise() - low)
    return 0.4 * low
  })
}

/** Kicks at irregular moments, 0.3 to 0.9 seconds apart: hits, but no tempo. */
export function scattered(seconds: number): Float32Array {
  const random = noiseSource(5)
  let next = START
  let hit = -1
  return render(seconds, (t) => {
    if (t >= next) {
      hit = t
      next = t + 0.3 + 0.3 * (random() + 1)
    }
    const k = hit < 0 ? -1 : t - hit
    return k < 0 ? 0 : 0.9 * Math.exp(-k / 0.12) * Math.sin(2 * Math.PI * (48 * k + 110 * 0.03 * (1 - Math.exp(-k / 0.03))))
  })
}
