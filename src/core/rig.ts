// The lighting desk: decides from moment to moment which lamps on the truss are on, where they point
// and in which colour. It only decides; drawing the light is somebody else's job.
//
// A beat is answered at once: the lamps jump brighter and tip to the side. What keeps the stage from
// turning into a strobe is that such a jump happens at most a few times a second, however fast the
// music; everything else about the brightness changes slowly.

import type { Rgb } from './accent'
import type { StageSignal } from './signal'

/** Lamps on the truss, evenly spread from left to right. */
export const FIXTURES = 10

/** How much of a show there is: no light at all, a picture that stands still, a restrained show, or everything. */
export type Show = 'off' | 'still' | 'subtle' | 'full'

export interface RigInput {
  signal: StageSignal
  /** Without music the house lights are up and the lamps are off. */
  playing: boolean
  /** Somebody is talking instead of a song playing: one spot on them, nothing else. */
  speaking: boolean
  show: Show
  /** The colours of the current cover, the main one first. */
  palette: readonly Rgb[]
}

/** The same arrays are handed out every time; copy what has to be kept. */
export interface RigFrame {
  /** Four numbers per lamp: place on the truss (-1 left .. 1 right), angle from straight down in radians, beam width, brightness 0..1. */
  beams: Float32Array
  /** Three numbers per lamp: red, green, blue, 0..1. */
  colors: Float32Array
  /** Coloured light flooding in from the sides, 0..1. */
  wash: number
  /** Glow where the beams meet the floor, 0..1. */
  floor: number
  /** The plain light of a hall between songs, 0..1. */
  house: number
  /** Brightness of the screen behind the stage, 0..1. */
  wall: number
  /** Seconds the haze has drifted. */
  drift: number
}

const AMBER = [1, 0.7, 0.4]
/** Radians per second the patterns move at, per mood. */
const SPEED = [0.22, 0.55, 1]
/** How far a beat pushes the pattern on, per mood. */
const KICK = [0.1, 0.3, 0.5]
/** How far a beat tips each lamp, alternately to one side and the other, before it swings back. */
const NOD = [0.05, 0.11, 0.17]
const BRIGHTNESS = [0.7, 0.8, 0.95]
const WASH = [0.18, 0.34, 0.55]
const FLOOR = [0.15, 0.3, 0.45]
/** Which lamps are on, per mood. A quiet passage has two spots and a faint pair between them. */
const LIT = [
  [0, 0, 1, 0, 0.35, 0.35, 0, 1, 0, 0],
  [1, 0, 1, 0, 1, 1, 0, 1, 0, 1],
  [1, 1, 1, 1, 1, 1, 1, 1, 1, 1]
]
const SPOT = [0, 0, 0, 0, 1, 1, 0, 0, 0, 0]
/** How much of a lamp's brightness goes with the beat: it is this much brighter on a beat than between two. */
const BEAT_DEPTH = 0.4
/**
 * Jumps in brightness are never closer together than this: three flashes a second is the limit of what
 * is safe to look at. The signal already spaces its pulses out; this holds whatever it is handed.
 */
const PULSE_APART_MS = 320
const PULSE_DECAY_MS = 170
/** How long the burst of light on a drop takes to die away. */
const BURST_DECAY_MS = 1100
const LOOK_BEATS = 16
/** A beat every this many milliseconds is what the patterns were made for; faster beats each push them on less. */
const EASY_BEAT_MS = 480
const LOOK_MS = 24_000
const CUE_DOWN_MS = 350
const CUE_UP_MS = 900
const CUE_FLOOR = 0.15
const CUE_APART_MS = 1500

export interface Rig {
  /** Moves the desk on by `dtMs` and says what the stage looks like now. */
  step(input: RigInput, dtMs: number): RigFrame
  /** A new song: the lights dip and come up again. */
  cue(): void
}

export function createRig(): Rig {
  const beams = new Float32Array(FIXTURES * 4)
  const colors = new Float32Array(FIXTURES * 3)
  const frame: RigFrame = { beams, colors, wash: 0, floor: 0, house: 1, wall: 0.5, drift: 0 }
  // How bright each lamp is for the mood alone, before beats, bursts and the dip of a cue.
  const body = new Float32Array(FIXTURES)
  // Each lamp's own colour, before a burst bleaches it.
  const tone = new Float32Array(FIXTURES * 3)
  let wash = 0
  let floor = 0
  let wall = 0.5
  let level = 0.6
  let started = false
  let clock = 0
  let phase = 0
  let phaseTarget = 0
  let look = 0
  let lookBeats = 0
  let lookSince = 0
  let lastBeats = 0
  let lastPulses = 0
  let lastDrops = 0
  let nod = 0
  let nodSide = 1
  let pulse = 0
  let pulseAt = -Infinity
  let pulseShown = 0
  let burst = 0
  let burstShown = 0
  let cueAt = -Infinity
  let cueWanted = false

  for (let i = 0; i < FIXTURES; i++) beams[i * 4] = ((i + 0.5) / FIXTURES) * 2 - 1

  return {
    cue() {
      cueWanted = true
    },

    step({ signal, playing, speaking, show, palette }, dtMs) {
      const dt = Math.min(Math.max(dtMs, 0), 100)
      // The first picture is the finished one, not a fade towards it.
      const first = !started
      started = true
      const k = (tau: number): number => (first ? 1 : 1 - Math.exp(-dt / tau))
      clock += dt

      const off = show === 'off'
      const moving = playing && show !== 'off' && show !== 'still'
      const live = moving && signal.live
      const mood = !live || speaking ? 0 : show === 'subtle' ? Math.min(signal.mood, 1) : signal.mood
      const scale = show === 'subtle' ? 0.5 : 1

      const fresh = signal.beats - lastBeats
      const flashes = signal.pulses - lastPulses
      const dropped = signal.drops - lastDrops
      lastBeats = signal.beats
      lastPulses = signal.pulses
      lastDrops = signal.drops
      // In fast music every beat still moves the lamps, but not as far, and a pattern lasts more of them.
      const beatMs = signal.tempo > 0 ? 60_000 / signal.tempo : EASY_BEAT_MS
      const hurry = Math.min(1, Math.max(0.6, beatMs / EASY_BEAT_MS))
      if (moving) {
        phaseTarget += (SPEED[mood] * scale * (0.8 + 0.5 * (live ? signal.energy : 0)) * dt) / 1000
        frame.drift += (dt / 1000) * (0.5 + 0.7 * (live ? signal.energy : 0))
        if (live && fresh > 0) {
          phaseTarget += KICK[mood] * scale * hurry
          nodSide = -nodSide
          nod = nodSide * NOD[mood] * scale
          lookBeats += fresh
        }
        if (live && flashes > 0 && clock - pulseAt >= PULSE_APART_MS) {
          pulseAt = clock
          pulse = Math.max(0.6, signal.beat)
        }
        // A drop: every lamp on, thrown wide open, in a new pattern.
        if (live && dropped > 0 && !speaking) {
          burst = scale
          phaseTarget += 1.2
          look++
          lookBeats = 0
          lookSince = clock
        }
        // Every few bars the lamps take up a new pattern and trade colours.
        if (lookBeats >= (hurry < 0.8 ? 2 * LOOK_BEATS : LOOK_BEATS) || clock - lookSince > LOOK_MS) {
          look++
          lookBeats = 0
          lookSince = clock
        }
      }
      if (!live) pulse = burst = 0
      phase += (phaseTarget - phase) * k(150)
      nod *= Math.exp(-dt / 220)
      pulse *= Math.exp(-dt / PULSE_DECAY_MS)
      burst *= Math.exp(-dt / BURST_DECAY_MS)
      // Two frames to get there: at once to the eye, without the hard edge of a switch.
      pulseShown += (pulse - pulseShown) * k(22)
      burstShown += (burst - burstShown) * k(45)
      level += ((live ? signal.level : 0.6) - level) * k(120)

      if (cueWanted) {
        cueWanted = false
        if (moving && clock - cueAt > CUE_APART_MS) cueAt = clock
      }
      const sinceCue = clock - cueAt
      const rise = Math.min(1, (sinceCue - CUE_DOWN_MS) / CUE_UP_MS)
      const dim = sinceCue < CUE_DOWN_MS ? 1 - (1 - CUE_FLOOR) * (sinceCue / CUE_DOWN_MS) : CUE_FLOOR + (1 - CUE_FLOOR) * rise * rise * (3 - 2 * rise)

      // On a drop every lamp is on, whatever the mood was a moment ago; a restrained show keeps its few.
      const shown = burst > 0.3 && show === 'full' ? 2 : mood
      const lit = !playing || off ? null : speaking ? SPOT : LIT[shown]
      const depth = BEAT_DEPTH * scale
      // Between two beats the lamps sit a little below their brightness, on a beat a little above.
      const gain = live ? (1 - depth / 2 + depth * pulseShown) * (1 + 0.25 * (level - 0.6)) + 0.3 * burstShown : 1
      // Wide open for the first half second of a burst, then back into the pattern.
      const fan = Math.min(1, burst * 1.6)
      const kAngle = k(130)
      const kWidth = k(70)
      const kColor = k(500)
      for (let i = 0; i < FIXTURES; i++) {
        const u = beams[i * 4]
        let angle: number
        if (!playing) angle = 0.1 * u
        else if (speaking) angle = -1.3 * u
        else if (mood === 0) angle = 0.16 * u + 0.12 * Math.sin(phase * 0.7 + i * 1.7)
        else if (look % 4 === 0) angle = u * (0.25 + 0.2 * (1 + Math.sin(phase)))
        else if (look % 4 === 1) angle = -u * (0.15 + 0.25 * (1 + Math.sin(phase)))
        else if (look % 4 === 2) angle = 0.5 * Math.sin(phase + i * 0.7)
        else angle = 0.42 * Math.sin(phase) * (i % 2 ? 1 : -1) + 0.1 * u
        if (playing && !speaking) angle = angle * (1 - fan) + 0.8 * u * fan + nod * (i % 2 ? 1 : -1)
        beams[i * 4 + 1] += (angle - beams[i * 4 + 1]) * kAngle

        const width = (mood === 0 ? 0.075 : 0.05) + (live ? 0.03 * signal.bass + 0.012 * pulseShown : 0) + 0.03 * burstShown
        beams[i * 4 + 2] += (width - beams[i * 4 + 2]) * kWidth

        const wanted = lit ? lit[i] * BRIGHTNESS[shown] : 0
        body[i] += (wanted - body[i]) * k(wanted > body[i] ? 110 : 280)
        beams[i * 4 + 3] = Math.min(1, body[i] * gain * dim)

        const own = palette.length > 0 ? palette[(i + look) % palette.length] : null
        // Quiet passages are lit warm, whatever the cover; someone talking stands in plain warm light.
        const warm = speaking ? 0.85 : mood === 0 ? 0.55 : 0
        for (let c = 0; c < 3; c++) {
          const pure = own ? [own.r, own.g, own.b][c] / 255 : 1
          const target = pure + (AMBER[c] - pure) * warm
          tone[i * 3 + c] += (target - tone[i * 3 + c]) * kColor
          // A burst bleaches the colours towards white, as lamps at full power do.
          colors[i * 3 + c] = tone[i * 3 + c] + (1 - tone[i * 3 + c]) * 0.45 * burstShown
        }
      }

      const lighting = playing && !off
      const washTarget = lighting && !speaking ? WASH[mood] * (0.7 + 0.3 * level) + (live ? 0.16 * scale * pulseShown + 0.5 * burstShown : 0) : 0
      wash += (washTarget - wash) * k(160)
      const floorTarget = !lighting ? (off ? 0 : 0.05) : FLOOR[mood] + (live ? 0.35 * signal.bass + 0.2 * scale * pulseShown + 0.4 * burstShown : 0)
      floor += (floorTarget - floor) * k(90)
      frame.house += ((playing || off ? 0 : 1) - frame.house) * k(700)
      // The screen stays within a narrow range while music plays; it breathes, it does not blink.
      const wallTarget = !playing ? 0.5 : live ? Math.min(1, 0.76 + 0.2 * level + 0.04 * pulseShown + 0.2 * burstShown) : 0.88
      wall += (wallTarget - wall) * k(150)

      frame.wash = wash * dim
      frame.floor = floor * dim
      frame.wall = wall * (0.4 + 0.6 * dim)
      return frame
    }
  }
}
