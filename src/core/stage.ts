// Turns raw loudness readings of what the computer is playing into what a lighting desk works with:
// how loud it is, where the beats fall and how much is going on. Knows nothing about drawing.

import { createGrid } from './tempo'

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
  /** Jumps up on a pulse and falls away again within a fraction of a second. */
  beat: number
  /** How many beats there have been; a change means a new one. Fast music has more than three a second. */
  beats: number
  /**
   * How many of those beats were ones to flash on; a change means a new one. They are never closer
   * together than a third of a second, however fast the music: in fast music, every second beat.
   */
  pulses: number
  /** Beats per minute, while the music keeps a steady tempo; otherwise 0. */
  tempo: number
  /** How many times the music has come crashing back in after holding back; a change means it just did. */
  drops: number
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
  envelope: { level: [25, 220], bass: [15, 150], mid: [30, 200], high: [15, 110] },
  /**
   * An onset is a moment in which the sound grows: in the bass, the low mids, the mids or the highs. A
   * kick drum shows in all of them, and where the bass never lets up, as in hard techno, only in the
   * upper ones.
   */
  onset: {
    /** How much each band's growth counts: bass, low mids, mids, highs. Cymbals are not the beat. */
    weights: [1, 1, 0.7, 0.15],
    /** Growth of fewer dB than this is the sound wavering, not growing. */
    deadDb: [3, 3, 2, 2],
    /** A band this far below the loudest recent level is taken to be silent; in dB. */
    floorDb: -34,
    /** An onset stands out from its recent average by this many average deviations, and by at least `least`. */
    above: 2,
    least: 6,
    windowMs: 1000,
    /** An onset as strong as this counts as full strength. */
    full: 20
  },
  beat: {
    /** Without a steady tempo, onsets closer together than this are one beat. */
    refractoryMs: 280,
    decayMs: 200,
    /**
     * Pulses, the beats to flash on, are at least this far apart: three flashes a second is the limit
     * of what is safe to look at. `pulseSteadyMs` is the same for music with a steady tempo, where it
     * decides between every beat and every second one; around it there is some play, so that music
     * right at the limit does not switch back and forth.
     */
    pulseApartMs: 345,
    pulseSteadyMs: [340, 350]
  },
  energy: {
    averageMs: 2000,
    rateMs: 2500,
    /** Beats per second that count as full. */
    fullRate: 2.2,
    /** Growth in a band counts towards how much is going on from this many dB up, and fully 6 dB above that. */
    busyDeadDb: [4, 3, 2.5, 2.5],
    /** That much growth per second, summed over the bands, counts as full. */
    fullBusy: 8,
    /** Level, how much is going on, brightness of the sound. The level counts least: it is evened out by design. */
    weights: [0.2, 0.5, 0.3],
    riseMs: 600,
    fallMs: 3000,
    /** Energy above which the mood goes up a step, and below which it comes down again. */
    up: [0.4, 0.66],
    down: [0.3, 0.54],
    /** How long a mood lasts at least before the next step: going up is quick, coming down takes its time. */
    dwellUpMs: 900,
    dwellDownMs: 2500
  },
  /** A drop: an onset on which the music is suddenly all there, after it held back. */
  drop: {
    /** A drop is looked for this long after an onset; the sound needs a moment to show what it has become. */
    armedMs: 140,
    apartMs: 6000,
    /** Not in the first moments after a silence: a song starting is not a drop. */
    settleMs: 1500,
    /** Without bass it is an accent, not a drop. */
    bass: 0.55,
    /** The bass is back: there was none to speak of for this long. */
    bassGoneMs: 2000,
    /** It is much louder than anything was over the last seconds. */
    levelHigh: 0.85,
    levelJump: 0.28,
    levelFadeMs: 3000,
    /** It is this many times louder than the loudest there was before the onset. */
    surge: 1.8,
    /**
     * It comes right after a gap: the music played for at least `gapAfterMs`, then fell below `gapLevel`
     * for at least `gapMs`, and that ended no more than `gapWithinMs` before the onset.
     */
    gapLevel: 0.3,
    gapMs: 100,
    gapAfterMs: 1500,
    gapWithinMs: 450,
    gapStrength: 0.8,
    /** What a drop lifts the energy to; the mood goes to the top at once. */
    energy: 0.9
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
  /** A new song begins: whatever tempo the last one had is no guide to this one. */
  newSong(): void
  /** Forgets everything, as if nothing had been heard yet. */
  reset(): void
}

export function createStage(tuning = TUNING): Stage {
  const { gain, envelope, onset, beat, energy: en, drop, starve } = tuning
  const grid = createGrid()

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
  // Time in readings alone. Beats are told by this, so that they fall the same however the readings arrive.
  let hopClock = 0
  // Each band's loudness in dB one and two readings ago, and the bass of the reading before.
  let past1 = [0, 0, 0, 0]
  let past2 = [0, 0, 0, 0]
  let bassBefore = 0
  let onsetMean = 0
  let onsetDev = 0
  let onsetBefore = 0
  let lastBeatHop = -Infinity
  let lastPulseHop = -Infinity
  let beatAt = -Infinity
  let beatStrength = 0
  let beats = 0
  let pulses = 0
  // In a steady tempo, every how-many-th beat is a pulse, and which beat of those this is.
  let pulseEvery = 1
  let pulseCount = 0
  let rate = 0
  let busy = 0
  let levelAverage = 0
  let brightness = 0
  let energy = 0
  let mood: Mood = 0
  let moodSince = -Infinity
  // The loudest the level was over the last seconds. It starts out as if music had been playing, so
  // that the first bars of a song are not taken for something new.
  let levelPeak = 1
  let audibleMs = 0
  let bassGoneMs = 0
  let loudMs = 0
  let loudBeforeGap = 0
  let quietMs = 0
  let gapAt = -Infinity
  // The latest onset, as a drop would want to know it.
  let armAt = -Infinity
  let armStrength = 0
  let armLoudest = Infinity
  let armPeak = 1
  let armBassGone = 0
  let lastDropHop = -Infinity
  let drops = 0

  function settleMood(): void {
    const held = clock - moodSince
    let next = mood
    if (mood < 2 && energy > en.up[mood] && held >= en.dwellUpMs) next = (mood + 1) as Mood
    else if (mood > 0 && energy < en.down[mood - 1] && held >= en.dwellDownMs) next = (mood - 1) as Mood
    if (next !== mood) {
      mood = next
      moodSince = clock
    }
  }

  /** Forgets what is known of the beat, after a hole in the readings or a long silence. */
  function forgetBeat(): void {
    grid.reset()
    onsetMean = onsetDev = onsetBefore = 0
    pulseEvery = 1
    pulseCount = 0
  }

  function countBeat(nowMs: number, strength: number): void {
    beats++
    lastBeatHop = hopClock
    rate = Math.min(rate + 1000 / en.rateMs, 1.3 * en.fullRate)
    let pulse: boolean
    if (grid.driving) {
      // A steady tempo: every beat if they are far enough apart, otherwise every second or third.
      const period = grid.period * tuning.hopMs
      if (pulseEvery * period < beat.pulseSteadyMs[0]) pulseEvery++
      else if (pulseEvery > 1 && (pulseEvery - 1) * period >= beat.pulseSteadyMs[1]) pulseEvery--
      pulse = pulseCount++ % pulseEvery === 0
    } else {
      pulseCount = 0
      pulse = true
    }
    // The grid ticks on readings, so its beats come a reading early or late; that much play it gets.
    if (!pulse || hopClock - lastPulseHop < (grid.driving ? beat.pulseSteadyMs[0] - tuning.hopMs : beat.pulseApartMs)) return
    pulses++
    lastPulseHop = hopClock
    beatAt = nowMs
    beatStrength = strength
  }

  /**
   * Moves on by one reading: `strength` is how much it stood out, `candidate` whether that makes it an
   * onset. Decides whether a beat falls on it.
   */
  function tick(strength: number, candidate: boolean, quiet: boolean, nowMs: number): void {
    hopClock += tuning.hopMs
    const onGrid = grid.step(strength, quiet)
    const full = 0.5 + 0.5 * clamp01(strength / onset.full)
    if (grid.driving) {
      // In a steady tempo the grid says where the beats are; a kick that cannot be made out still counts.
      if (onGrid) countBeat(nowMs, Math.max(full, 0.75))
    } else if (candidate && hopClock - lastBeatHop >= beat.refractoryMs) {
      grid.anchor()
      countBeat(nowMs, full)
    }
  }

  return {
    feed(frame, nowMs) {
      // Counting readings instead of trusting the clock keeps the result the same whether they
      // arrive evenly or in bursts, and whether or not one got lost.
      const seq = frame[0]
      const jump = lastSeq < 0 ? 1 : (seq - lastSeq + SEQ_WRAP) % SEQ_WRAP
      const hops = Math.min(10, Math.max(1, jump))
      if (jump > 10 || nowMs - lastFeedAt > starve.deadMs) forgetBeat()
      lastSeq = seq
      lastFeedAt = nowMs
      const ms = hops * tuning.hopMs
      clock += ms
      const k = (tau: number): number => 1 - Math.exp(-ms / tau)
      const follow = (value: number, target: number, [attack, decay]: number[]): number => value + (target - value) * k(target > value ? attack : decay)
      // Readings that went missing are moments like any other, only without anything known of them.
      for (let i = 1; i < hops; i++) tick(0, false, false, nowMs)

      const rms = frame[1]
      const x = [0, 0, 0, 0, 0]
      let bright = 0
      let strength = 0
      let growth = 0
      let candidate = false
      let loudest = Infinity
      rate *= Math.exp(-ms / en.rateMs)

      if (rms < tuning.gate) {
        silentMs += ms
        bassBefore = 0
        // Whatever comes after a silence grows out of nothing.
        const nothing = db(Math.max(ref[0], gain.floorRms)) + onset.floorDb
        past1 = [nothing, nothing, nothing, nothing]
        past2 = past1
      } else {
        const snap = silentMs >= gain.snapAfterMs
        silentMs = 0
        audibleMs = snap ? ms : audibleMs + ms
        if (snap) {
          levelPeak = 1
          bassGoneMs = 0
          forgetBeat()
        }
        loudest = ref[0]
        for (let i = 0; i < 5; i++) {
          const value = frame[i + 1]
          const next = snap ? value : ref[i] + (value - ref[i]) * k(value > ref[i] ? gain.attackMs : gain.releaseMs)
          ref[i] = Math.max(next, i === 0 ? gain.floorRms : gain.floorBand)
          x[i] = clamp01(1 + db(value / ref[i]) / gain.rangeDb)
        }

        // How much each band grew, in dB. Measured against the overall level, so that it comes out the
        // same at any volume, and with a floor, so that a band coming out of nothing is not a
        // thousandfold growth. The bass is taken over two readings: a low note is too long a wave to
        // be measured in one, and wavers.
        const floor = db(ref[0]) + onset.floorDb
        const nothing = Math.pow(10, floor / 10)
        const now = [0, 0, 0, 0]
        for (let i = 0; i < 4; i++) {
          const value = frame[i + 2]
          const power = i === 0 ? (value * value + bassBefore * bassBefore) / 2 : value * value
          now[i] = 10 * Math.log10(power + nothing)
          if (snap) past1[i] = past2[i] = floor
          strength += onset.weights[i] * Math.max(0, now[i] - Math.min(past1[i], past2[i]) - onset.deadDb[i])
          growth += clamp01((now[i] - past1[i] - en.busyDeadDb[i]) / 6)
        }
        bassBefore = frame[2]
        past2 = past1
        past1 = now
        candidate = strength > Math.max(onset.least, onsetMean + onset.above * onsetDev) && strength >= onsetBefore

        // Music with a lot going on is bright: cymbals, hi-hats, distortion. A quiet passage is not.
        bright = clamp01((db(frame[5] / rms) + 32) / 20)
      }
      // The averages learn from a reading only after it was judged against them.
      const kw = k(onset.windowMs)
      onsetMean += (strength - onsetMean) * kw
      onsetDev += (Math.abs(strength - onsetMean) - onsetDev) * kw
      onsetBefore = strength

      level = follow(level, x[0], envelope.level)
      bass = follow(bass, x[1], envelope.bass)
      mid = follow(mid, (x[2] + x[3]) / 2, envelope.mid)
      high = follow(high, x[4], envelope.high)

      // A gap is a moment of near silence in music that was playing, and that has just ended.
      const quiet = x[0] < drop.gapLevel
      if (quiet) {
        if (quietMs === 0) loudBeforeGap = loudMs
        quietMs += ms
        loudMs = 0
      } else {
        if (quietMs >= drop.gapMs && loudBeforeGap >= drop.gapAfterMs) gapAt = hopClock + tuning.hopMs
        quietMs = 0
        loudMs += ms
      }

      tick(strength, candidate, quiet, nowMs)

      // One onset often shows in two readings running; what things were like before it is noted once.
      if (candidate && hopClock - armAt > drop.armedMs) {
        armAt = hopClock
        armStrength = 0.5 + 0.5 * clamp01(strength / onset.full)
        armLoudest = loudest
        armPeak = levelPeak
        armBassGone = bassGoneMs
      }
      // Up at once, down slowly: single hits with nothing between them keep it up.
      levelPeak = Math.max(level, levelPeak + (level - levelPeak) * k(drop.levelFadeMs))
      bassGoneMs = x[1] > drop.bass ? 0 : bassGoneMs + ms
      const armed = hopClock - armAt <= drop.armedMs && hopClock - lastDropHop >= drop.apartMs && audibleMs >= drop.settleMs
      if (armed && bass > drop.bass) {
        const bassBack = armBassGone >= drop.bassGoneMs
        const louder = level > drop.levelHigh && level - armPeak > drop.levelJump
        const surge = rms > drop.surge * armLoudest
        const afterGap = armAt - gapAt <= drop.gapWithinMs && armAt >= gapAt && armStrength >= drop.gapStrength
        if (bassBack || louder || surge || afterGap) {
          drops++
          lastDropHop = hopClock
          // The drop is a beat, and the one the grid goes by from here on.
          grid.anchor()
          if (hopClock - lastBeatHop > drop.armedMs) countBeat(nowMs, 1)
          // What the energy is made of takes seconds to build up; a drop does not wait for that.
          energy = Math.max(energy, drop.energy)
          rate = Math.max(rate, en.fullRate)
          levelAverage = Math.max(levelAverage, level)
          brightness = Math.max(brightness, bright)
          mood = 2
          moodSince = clock
        }
      }

      const ka = k(en.averageMs)
      levelAverage += (level - levelAverage) * ka
      brightness += (bright - brightness) * ka
      busy += (growth - busy) * ka
      // Whether a beat was found or not, music in which a lot happens is not a quiet passage.
      const going = Math.max(clamp01(rate / en.fullRate), clamp01(((1000 / tuning.hopMs) * busy) / en.fullBusy))
      const target = en.weights[0] * clamp01((levelAverage - 0.45) / 0.45) + en.weights[1] * going + en.weights[2] * brightness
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
          busy *= slow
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
        pulses,
        tempo: grid.driving ? grid.bpm : 0,
        drops,
        energy,
        mood
      }
    },

    newSong: forgetBeat,

    reset() {
      ref = [0, 0, 0, 0, 0]
      level = bass = mid = high = 0
      lastSeq = -1
      lastFeedAt = lastSampleAt = -Infinity
      silentMs = Infinity
      past1 = [0, 0, 0, 0]
      past2 = [0, 0, 0, 0]
      bassBefore = 0
      forgetBeat()
      lastBeatHop = lastPulseHop = beatAt = -Infinity
      beatStrength = rate = busy = levelAverage = brightness = energy = 0
      mood = 0
      moodSince = -Infinity
      levelPeak = armPeak = 1
      audibleMs = bassGoneMs = loudMs = loudBeforeGap = quietMs = 0
      gapAt = armAt = lastDropHop = -Infinity
      armLoudest = Infinity
    }
  }
}
