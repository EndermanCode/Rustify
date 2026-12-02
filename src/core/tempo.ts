// Finds the tempo of music from how strongly each moment stands out, and keeps time with it: a grid of
// beats that goes on ticking through bars in which the beat itself cannot be made out.
//
// Everything is counted in readings ("hops", a fiftieth of a second each), not in clock time, so the
// result does not depend on when the readings happen to arrive.

/** How far back the strengths are kept, in hops. A power of two, so that a position wraps with a mask. */
const RING = 256
const MASK = RING - 1
/** Beats are looked for at distances up to this many hops. */
const MAX_LAG = 144
/** The periods a beat may have: 13 hops is 231 BPM, 36 hops is 83 BPM. */
const MIN_PERIOD = 13
const MAX_PERIOD = 36
const PERIOD_STEP = 0.1
/** How strongly the past counts in the comparison of now with then: it fades over this many hops. */
const MEMORY = 200
/** A comparison is trusted once this many hops went into it. */
const SETTLED = 25
const ESTIMATE_EVERY = 10
const ESTIMATE_FROM = 100
/** How clearly a tempo has to stand out to be taken up, and below what it is let go of again. */
const LOCK_CONFIDENCE = 0.3
const UNLOCK_CONFIDENCE = 0.15
/** Estimates this close together, in hops, are the same tempo. */
const SAME = 0.45
const LOCK_AFTER = 5
/** A tempo this close to the one being kept is followed; one further away has to prove itself first. */
const FOLLOW = 0.6
/** Twice or half the tempo is the commonest mistake, so a move there needs more proof. */
const RETUNE_OCTAVE_AFTER = 15
const UNLOCK_WEAK_AFTER = 10
/**
 * A clear tempo that is neither the one being kept nor twice or half of it means the music has changed.
 * After this many such estimates the grid lets go, and beats are told one by one until the new tempo
 * has settled.
 */
const UNLOCK_OTHER_AFTER = 3
/** How far back the grid is laid against the strengths to find where its beats fall. */
const PHASE_SPAN = 126
const PHASE_STEP = 0.25
const PHASE_FADE = 100
/** The beats have to stand out this much from what lies between them for their place to be trusted. */
const PHASE_CLEAR = 1.5
/** The most the grid is moved per estimate, in hops; small, so that it glides instead of stumbling. */
const PHASE_NUDGE = 0.6
const REPHASE_AFTER = 5
/**
 * From the hop where a beat shows in the smoothed strengths back to the beat itself: the smoothing
 * centres one hop back, a reading is taken at the end of its hop, and a beat falls somewhere within.
 * One hop more makes up for the grid only ever ticking on a reading.
 */
const SHOWS_AFTER = 2.5
const ANCHOR_LEAD = 1
/** The beat counts as gone when the strengths fall to this share of what they were, and as back at that share. */
const MUTE_BELOW = 0.3
const UNMUTE_ABOVE = 0.5
const MUTE_FAST = 20
const MUTE_SLOW = 400
const QUIET_HOPS = 5

export interface Grid {
  /**
   * Takes how strongly this hop stood out, and whether it was near silent. Says whether a beat of the
   * grid falls on this hop.
   */
  step(strength: number, quiet: boolean): boolean
  /** A beat was heard just now: the grid is put on it. */
  anchor(): void
  reset(): void
  /** A tempo was found and is being kept. */
  readonly locked: boolean
  /** The grid is the one to say where the beats are: a tempo is kept and the music still has a beat. */
  readonly driving: boolean
  /** Hops between two beats; 0 while no tempo is kept. */
  readonly period: number
  /** Beats per minute; 0 while no tempo is kept. */
  readonly bpm: number
  /** How clearly the tempo stands out, about 0..1. */
  readonly confidence: number
}

export function createGrid(): Grid {
  // Strength of each hop, smoothed over three, and the same with its recent average taken off.
  const smooth = new Float32Array(RING)
  const swing = new Float32Array(RING)
  // How alike now is to each distance back, averaged over the last seconds.
  const alike = new Float64Array(MAX_LAG + 1)
  let age = 0
  let before1 = 0
  let before2 = 0
  let mean = 0
  let locked = false
  let period = 0
  let confidence = 0
  let candidate = 0
  let agreed = 0
  let weak = 0
  let lost = 0
  let nextBeat = 0
  let lastBeat = -Infinity
  let astray = 0
  let fast = 0
  let slow = 0
  let muted = false
  let quietFor = 0

  /** Smoothed strength `back` hops ago; 0 is the latest. */
  function strengthAt(back: number): number {
    const whole = Math.floor(back)
    const a = smooth[(age - 1 - whole) & MASK]
    const b = smooth[(age - 2 - whole) & MASK]
    return a + (b - a) * (back - whole)
  }

  /** How alike now is to `lag` hops ago, made up for the little that went into it at first. */
  function alikeAt(lag: number): number {
    const whole = Math.floor(lag)
    const at = (l: number): number => alike[l] / (1 - Math.pow(1 - 1 / MEMORY, age - l))
    const a = at(whole)
    return whole >= MAX_LAG ? a : a + (at(whole + 1) - a) * (lag - whole)
  }

  /**
   * The same over a hop and a half to either side. A beat that falls between two hops shows half at one
   * distance and half at the next; taken together it weighs as much as one that falls on a hop.
   */
  function around(lag: number): number {
    let sum = 0
    for (let offset = -1.5; offset <= 1.5; offset += 0.5) sum += alikeAt(Math.min(MAX_LAG, Math.max(0, lag + offset)))
    return sum
  }

  /** How well a beat every `p` hops fits: how alike the music is to itself one, two, three and four beats back. */
  function fit(p: number): number {
    let sum = 0
    let count = 0
    for (let k = 1; k <= 4; k++) {
      const lag = k * p
      if (lag > MAX_LAG || age - lag < SETTLED) break
      sum += alikeAt(lag)
      count++
    }
    return count >= 2 ? sum / count : -Infinity
  }

  function bestFit(from: number, to: number): [number, number] {
    let best = 0
    let bestFit = -Infinity
    for (let p = from; p <= to + 1e-9; p += PERIOD_STEP) {
      const f = fit(p)
      if (f > bestFit) {
        bestFit = f
        best = p
      }
    }
    return [best, bestFit]
  }

  /** Lays the grid against the recent strengths and moves it to where its beats fall, at once or by a little. */
  function place(atOnce: boolean): void {
    let bestBack = 0
    let bestSum = -1
    let total = 0
    let tried = 0
    for (let back = 0; back < period; back += PHASE_STEP) {
      let sum = 0
      for (let at = back; at < PHASE_SPAN && at < age - 2; at += period) sum += strengthAt(at) * Math.exp(-at / PHASE_FADE)
      total += sum
      tried++
      if (sum > bestSum) {
        bestSum = sum
        bestBack = back
      }
    }
    const latest = age - bestBack - SHOWS_AFTER
    if (atOnce) {
      nextBeat = latest
      while (nextBeat <= age || nextBeat < lastBeat + 0.6 * period) nextBeat += period
      astray = 0
      return
    }
    if (bestSum < (PHASE_CLEAR * total) / tried) return
    let error = (((latest - nextBeat) % period) + period) % period
    if (error > period / 2) error -= period
    if (Math.abs(error) > period / 4) {
      // Far off for a while: the music has moved, so the grid jumps after it.
      if (++astray >= REPHASE_AFTER) {
        nextBeat += error
        astray = 0
      }
    } else {
      astray = 0
      nextBeat += Math.max(-PHASE_NUDGE, Math.min(PHASE_NUDGE, 0.3 * error))
    }
  }

  function estimate(): void {
    const zero = alikeAt(0)
    let [best, bestOf] = bestFit(MIN_PERIOD, MAX_PERIOD)
    if (!(zero > 1e-9) || !Number.isFinite(bestOf)) {
      confidence = 0
    } else {
      // A beat every p hops fits a beat every 2p just as well. If the music is as alike to itself half
      // that distance back, the shorter one is the beat.
      const half = best / 2
      if (half >= MIN_PERIOD && around(half) >= 0.9 * around(best)) {
        ;[best, bestOf] = bestFit(Math.max(MIN_PERIOD, half - 0.5), half + 0.5)
      }
      confidence = bestOf / zero
    }
    const clear = confidence >= LOCK_CONFIDENCE
    const same = Math.abs(best - candidate) <= SAME

    if (!locked) {
      agreed = clear ? (same ? agreed + 1 : 1) : 0
      candidate = best
      if (agreed >= LOCK_AFTER) {
        locked = true
        period = best
        agreed = weak = lost = 0
        place(true)
      }
      return
    }

    weak = confidence < UNLOCK_CONFIDENCE ? weak + 1 : 0
    if (clear && Math.abs(best - period) <= FOLLOW) {
      period += 0.3 * (best - period)
      agreed = lost = 0
    } else if (clear) {
      agreed = same ? agreed + 1 : 1
      const ratio = best / period
      const octave = Math.abs(ratio - 2) < 0.12 || Math.abs(ratio - 0.5) < 0.04
      // Twice or half the tempo still has its beats on the grid's; the grid is kept until that is certain.
      if (octave && agreed >= RETUNE_OCTAVE_AFTER) {
        period = best
        agreed = lost = 0
        candidate = best
        place(true)
        return
      }
      lost = octave ? 0 : lost + 1
    } else lost = 0
    candidate = best
    if (weak >= UNLOCK_WEAK_AFTER || lost >= UNLOCK_OTHER_AFTER) {
      locked = false
      period = 0
      agreed = weak = lost = 0
    } else place(false)
  }

  return {
    step(strength, quiet) {
      // One very loud hit must not outweigh everything else in the comparison.
      const now = Math.min(strength, 20)
      const s = (now + before1 + before2) / 3
      before2 = before1
      before1 = now
      mean += (s - mean) / 100
      const d = s - mean
      smooth[age & MASK] = s
      swing[age & MASK] = d
      const lags = Math.min(MAX_LAG, age)
      for (let l = 0; l <= lags; l++) alike[l] += (d * swing[(age - l) & MASK] - alike[l]) / MEMORY
      age++

      // Whether the music still has a beat: its strengths against what they were before they fell.
      fast += (s - fast) / MUTE_FAST
      if (!muted) slow += (s - slow) / MUTE_SLOW
      quietFor = quiet ? quietFor + 1 : 0
      if (!muted && (fast < MUTE_BELOW * slow || quietFor >= QUIET_HOPS)) muted = true
      else if (muted && fast > UNMUTE_ABOVE * slow && quietFor === 0) muted = false

      if (age >= ESTIMATE_FROM && age % ESTIMATE_EVERY === 0) estimate()
      if (!locked || age < nextBeat) return false
      nextBeat += period
      // While the beat is gone the grid keeps counting to itself, to be in step when it comes back.
      if (muted) return false
      lastBeat = age
      return true
    },

    anchor() {
      lastBeat = age
      if (locked) nextBeat = age - ANCHOR_LEAD + period
    },

    reset() {
      smooth.fill(0)
      swing.fill(0)
      alike.fill(0)
      age = 0
      before1 = before2 = mean = 0
      locked = muted = false
      period = confidence = candidate = 0
      agreed = weak = lost = astray = quietFor = 0
      nextBeat = fast = slow = 0
      lastBeat = -Infinity
    },

    get locked() {
      return locked
    },
    get driving() {
      return locked && !muted
    },
    get period() {
      return period
    },
    get bpm() {
      return locked ? 3000 / period : 0
    },
    get confidence() {
      return confidence
    }
  }
}
