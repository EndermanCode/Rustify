// Turns raw loudness readings of what the computer is playing into what a lighting desk works with:
// how loud it is, where the beats fall and how much is going on. Knows nothing about drawing.

/** One reading, 20 ms of sound: a running number, then linear RMS overall, of bass, low mids, mids and highs. */
export type AudioFrame = readonly number[]

/** 0 is a quiet passage, 1 a song in motion, 2 everything at once. */
export type Mood = 0 | 1 | 2

export interface StageSignal {
  /** Readings are arriving. Without them there is nothing to react to, only time passing. */
  live: boolean
  /** All 0..1 and independent of the volume the computer is set to. */
  level: number
  bass: number
  mid: number
  high: number
  /** Jumps up on a beat and falls away again within a fraction of a second. */
  beat: number
  /** How many beats there have been; a change means a new one. */
  beats: number
  /** How much is going on, over seconds rather than moments. */
  energy: number
  mood: Mood
}

/** Starting values, to be adjusted by ear against real music. Times are in milliseconds. */
export const TUNING = {
  hopMs: 20,
  /** Below this a reading counts as silence. */
  gate: 2e-4,
  gain: {
    attackMs: 250,
    releaseMs: 30_000,
    /** The loudest recent level is never taken to be lower than this, so that noise is not blown up into a show. */
    floorRms: 0.003,
    floorBand: 0.0015,
    /** This far below the loudest recent level reads as 0. */
    rangeDb: 24,
    /** After a silence this long the next sound sets the level anew instead of being measured against the old one. */
    snapAfterMs: 3000
  },
  /** How fast each value rises and falls. */
  envelope: { level: [40, 300], bass: [20, 180], mid: [40, 250], high: [20, 120] },
  beat: {
    windowMs: 800,
    /** How far the bass has to stand out from its recent average, in average deviations. */
    above: 1.6,
    /** How much it has to have grown over two readings. */
    rise: 1.35,
    floor: 0.45,
    /** Beats closer together than this are one; it also keeps the lights from flickering. */
    refractoryMs: 340,
    decayMs: 200,
    /** The same test on the overall level, for music without bass; it is stricter and counts for less. */
    broadAbove: 2.2,
    broadRise: 1.5,
    broadStrength: 0.6
  },
  energy: {
    averageMs: 3000,
    rateMs: 4000,
    /** Beats per second that count as full. */
    fullRate: 2.2,
    /** Level, beat density, brightness of the sound. The level counts least: it is evened out by design. */
    weights: [0.2, 0.5, 0.3],
    riseMs: 1200,
    fallMs: 4500,
    /** Energy above which the mood goes up a step, and below which it comes down again. */
    up: [0.4, 0.66],
    down: [0.3, 0.54],
    dwellMs: 2500
  },
  starve: { afterMs: 160, decayMs: 300, energyDecayMs: 3000, deadMs: 1500 }
}

const SEQ_WRAP = 1 << 20
const clamp01 = (x: number): number => Math.min(1, Math.max(0, x))
const db = (ratio: number): number => 20 * Math.log10(Math.max(ratio, 1e-9))

export interface Stage {
  /** Takes a reading. `nowMs` is any steadily running clock, the same one `sample` is asked with. */
  feed(frame: AudioFrame, nowMs: number): void
  sample(nowMs: number): StageSignal
  /** Forgets everything, as if nothing had been heard yet. */
  reset(): void
}

export function createStage(tuning = TUNING): Stage {
  const { gain, envelope, beat, energy: en, starve } = tuning

  // Loudest recent level of: overall, bass, low mids, mids, highs.
  let ref = [0, 0, 0, 0, 0]
  let level = 0
  let bass = 0
  let mid = 0
  let high = 0
  let lastSeq = -1
  let lastFeedAt = -Infinity
  let lastSampleAt = -Infinity
  let silentMs = Infinity
  // Time as the stage experiences it: sound heard plus time spent waiting for some.
  let clock = 0
  let bassMean = 0
  let bassDev = 0
  let bassPast = [0, 0]
  let allMean = 0
  let allDev = 0
  let allPast = [0, 0]
  let lastBeatClock = -Infinity
  let beatAt = -Infinity
  let beatStrength = 0
  let beats = 0
  let rate = 0
  let levelAverage = 0
  let brightness = 0
  let energy = 0
  let mood: Mood = 0
  let moodSince = -Infinity

  function settleMood(): void {
    if (clock - moodSince < en.dwellMs) return
    let next = mood
    if (mood < 2 && energy > en.up[mood]) next = (mood + 1) as Mood
    else if (mood > 0 && energy < en.down[mood - 1]) next = (mood - 1) as Mood
    if (next !== mood) {
      mood = next
      moodSince = clock
    }
  }

  return {
    feed(frame, nowMs) {
      // Counting readings instead of trusting the clock keeps the result the same whether they
      // arrive evenly or in bursts, and whether or not one got lost.
      const seq = frame[0]
      const hops = lastSeq < 0 ? 1 : Math.min(10, Math.max(1, (seq - lastSeq + SEQ_WRAP) % SEQ_WRAP))
      lastSeq = seq
      lastFeedAt = nowMs
      const ms = hops * tuning.hopMs
      clock += ms
      const k = (tau: number): number => 1 - Math.exp(-ms / tau)
      const follow = (value: number, target: number, [attack, decay]: number[]): number => value + (target - value) * k(target > value ? attack : decay)

      const rms = frame[1]
      const x = [0, 0, 0, 0, 0]
      let bright = 0
      rate *= Math.exp(-ms / en.rateMs)

      if (rms < tuning.gate) {
        silentMs += ms
      } else {
        const snap = silentMs >= gain.snapAfterMs
        silentMs = 0
        for (let i = 0; i < 5; i++) {
          const value = frame[i + 1]
          const next = snap ? value : ref[i] + (value - ref[i]) * k(value > ref[i] ? gain.attackMs : gain.releaseMs)
          ref[i] = Math.max(next, i === 0 ? gain.floorRms : gain.floorBand)
          x[i] = clamp01(1 + db(value / ref[i]) / gain.rangeDb)
        }
        if (snap) {
          bassPast = [0, 0]
          allPast = [0, 0]
        }

        const b = frame[2] / ref[1]
        const a = rms / ref[0]
        const due = clock - lastBeatClock >= beat.refractoryMs
        const kick = b > bassMean + beat.above * bassDev && b > beat.rise * bassPast[0] && x[1] > beat.floor
        const hit = a > allMean + beat.broadAbove * allDev && a > beat.broadRise * allPast[0] && x[0] > beat.floor
        if (due && (kick || hit)) {
          const strength = kick ? clamp01((b - bassMean) / Math.max(bassMean, 0.05) / 2) : beat.broadStrength * clamp01((a - allMean) / Math.max(allMean, 0.05) / 2)
          lastBeatClock = clock
          beatAt = nowMs
          beatStrength = 0.5 + 0.5 * strength
          beats++
          rate += 1000 / en.rateMs
        }
        // The averages learn from a reading only after it was judged against them.
        const kw = k(beat.windowMs)
        bassMean += (b - bassMean) * kw
        bassDev += (Math.abs(b - bassMean) - bassDev) * kw
        allMean += (a - allMean) * kw
        allDev += (Math.abs(a - allMean) - allDev) * kw
        bassPast = [bassPast[1], b]
        allPast = [allPast[1], a]

        // Music with a lot going on is bright: cymbals, hi-hats, distortion. A quiet passage is not.
        bright = clamp01((db(frame[5] / rms) + 32) / 20)
      }

      level = follow(level, x[0], envelope.level)
      bass = follow(bass, x[1], envelope.bass)
      mid = follow(mid, (x[2] + x[3]) / 2, envelope.mid)
      high = follow(high, x[4], envelope.high)

      const ka = k(en.averageMs)
      levelAverage += (level - levelAverage) * ka
      brightness += (bright - brightness) * ka
      const target = en.weights[0] * clamp01((levelAverage - 0.45) / 0.45) + en.weights[1] * clamp01(rate / en.fullRate) + en.weights[2] * brightness
      energy += (target - energy) * k(target > energy ? en.riseMs : en.fallMs)
      settleMood()
    },

    sample(nowMs) {
      const since = nowMs - lastFeedAt
      if (since > starve.afterMs) {
        // Nothing is coming in: everything dies away instead of freezing where it stood.
        const dt = Math.min(nowMs - Math.max(lastSampleAt, lastFeedAt + starve.afterMs), 1000)
        if (dt > 0) {
          const fade = Math.exp(-dt / starve.decayMs)
          level *= fade
          bass *= fade
          mid *= fade
          high *= fade
          const slow = Math.exp(-dt / starve.energyDecayMs)
          energy *= slow
          levelAverage *= slow
          brightness *= slow
          rate *= Math.exp(-dt / en.rateMs)
          clock += dt
          silentMs += dt
          settleMood()
        }
      }
      lastSampleAt = nowMs
      const age = nowMs - beatAt
      return {
        live: since < starve.deadMs,
        level,
        bass,
        mid,
        high,
        beat: age >= 0 ? beatStrength * Math.exp(-age / beat.decayMs) : 0,
        beats,
        energy,
        mood
      }
    },

    reset() {
      ref = [0, 0, 0, 0, 0]
      level = bass = mid = high = 0
      lastSeq = -1
      lastFeedAt = lastSampleAt = -Infinity
      silentMs = Infinity
      bassMean = bassDev = allMean = allDev = 0
      bassPast = [0, 0]
      allPast = [0, 0]
      lastBeatClock = beatAt = -Infinity
      beatStrength = rate = levelAverage = brightness = energy = 0
      mood = 0
      moodSince = -Infinity
    }
  }
}
