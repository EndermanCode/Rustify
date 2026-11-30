// The lighting desk: decides from moment to moment which lamps on the truss are on, where they point
// and in which colour. It only decides; drawing the light is somebody else's job.
//
// Nothing here ever flashes. A beat moves the lamps and widens their beams; brightness follows slowly
// and by a small amount, so that no music, however fast, can turn the stage into a strobe.

import type { Rgb } from './accent'
import type { StageSignal } from './stage'

/** Lamps on the truss, evenly spread from left to right. */
export const FIXTURES = 10

/** How much of a show there is: a still picture, a restrained one, or everything. */
export type Show = 'off' | 'subtle' | 'full'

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
const SPEED = [0.22, 0.5, 0.9]
/** How far a beat pushes the pattern on, per mood. */
const KICK = [0.1, 0.3, 0.5]
/** How far a beat tips each lamp, alternately to one side and the other, before it swings back. */
const NOD = [0.04, 0.09, 0.14]
const BRIGHTNESS = [0.55, 0.75, 0.95]
const WASH = [0.18, 0.34, 0.55]
const FLOOR = [0.15, 0.3, 0.45]
/** Which lamps are on, per mood. A quiet passage has two spots and a faint pair between them. */
const LIT = [
  [0, 0, 1, 0, 0.35, 0.35, 0, 1, 0, 0],
  [1, 0, 1, 0, 1, 1, 0, 1, 0, 1],
  [1, 1, 1, 1, 1, 1, 1, 1, 1, 1]
]
const SPOT = [0, 0, 0, 0, 1, 1, 0, 0, 0, 0]
/** The share of a lamp's brightness a beat may add. */
const BEAT_DEPTH = 0.18
const LOOK_BEATS = 16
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
  // What the lamps do before the dip of a cue is applied.
  const brightness = new Float32Array(FIXTURES)
  let wash = 0
  let floor = 0
  let wall = 0.5
  let started = false
  let clock = 0
  let phase = 0
  let phaseTarget = 0
  let look = 0
  let lookBeats = 0
  let lookSince = 0
  let lastBeats = 0
  let nod = 0
  let nodSide = 1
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

      const still = show === 'off'
      const live = playing && !still && signal.live
      const mood = !live || speaking ? 0 : show === 'subtle' ? Math.min(signal.mood, 1) : signal.mood
      const scale = show === 'subtle' ? 0.5 : 1

      const fresh = signal.beats - lastBeats
      lastBeats = signal.beats
      if (playing && !still) {
        phaseTarget += (SPEED[mood] * scale * dt) / 1000
        frame.drift += (dt / 1000) * (0.5 + 0.7 * (live ? signal.energy : 0))
        if (live && fresh > 0) {
          phaseTarget += KICK[mood] * scale
          nodSide = -nodSide
          nod = nodSide * NOD[mood] * scale
          lookBeats += fresh
        }
        // Every few bars the lamps take up a new pattern and trade colours.
        if (lookBeats >= LOOK_BEATS || clock - lookSince > LOOK_MS) {
          look++
          lookBeats = 0
          lookSince = clock
        }
      }
      phase += (phaseTarget - phase) * k(220)
      nod *= Math.exp(-dt / 260)

      if (cueWanted) {
        cueWanted = false
        if (!still && clock - cueAt > CUE_APART_MS) cueAt = clock
      }
      const sinceCue = clock - cueAt
      const rise = Math.min(1, (sinceCue - CUE_DOWN_MS) / CUE_UP_MS)
      const dim = sinceCue < CUE_DOWN_MS ? 1 - (1 - CUE_FLOOR) * (sinceCue / CUE_DOWN_MS) : CUE_FLOOR + (1 - CUE_FLOOR) * rise * rise * (3 - 2 * rise)

      const lit = !playing ? null : speaking ? SPOT : LIT[mood]
      const beat = live ? signal.beat : 0
      const kAngle = k(220)
      const kWidth = k(150)
      const kColor = k(700)
      for (let i = 0; i < FIXTURES; i++) {
        const u = beams[i * 4]
        let angle: number
        if (!playing) angle = 0.1 * u
        else if (speaking) angle = -0.5 * u
        else if (mood === 0) angle = 0.16 * u + 0.12 * Math.sin(phase * 0.7 + i * 1.7)
        else if (look % 4 === 0) angle = u * (0.25 + 0.2 * (1 + Math.sin(phase)))
        else if (look % 4 === 1) angle = -u * (0.15 + 0.25 * (1 + Math.sin(phase)))
        else if (look % 4 === 2) angle = 0.5 * Math.sin(phase + i * 0.7)
        else angle = 0.42 * Math.sin(phase) * (i % 2 ? 1 : -1) + 0.1 * u
        if (playing && !speaking) angle += nod * (i % 2 ? 1 : -1)
        beams[i * 4 + 1] += (angle - beams[i * 4 + 1]) * kAngle

        const width = (mood === 0 ? 0.075 : 0.05) + (live ? 0.03 * signal.bass : 0)
        beams[i * 4 + 2] += (width - beams[i * 4 + 2]) * kWidth

        const wanted = lit ? lit[i] * BRIGHTNESS[mood] * (live ? 1 + BEAT_DEPTH * scale * beat + 0.2 * (signal.level - 0.6) : 1) : 0
        // Slow to rise, slower to fall: what reaches the eye is a swell, never a flash.
        brightness[i] += (wanted - brightness[i]) * k(wanted > brightness[i] ? 180 : 350)
        beams[i * 4 + 3] = Math.min(1, brightness[i] * dim)

        const tone = palette.length > 0 ? palette[(i + look) % palette.length] : null
        // Quiet passages are lit warm, whatever the cover; someone talking stands in plain warm light.
        const warm = speaking ? 0.85 : mood === 0 ? 0.55 : 0
        for (let c = 0; c < 3; c++) {
          const own = tone ? [tone.r, tone.g, tone.b][c] / 255 : 1
          const target = own + (AMBER[c] - own) * warm
          colors[i * 3 + c] += (target - colors[i * 3 + c]) * kColor
        }
      }

      const washTarget = playing && !speaking ? WASH[mood] * (live ? 0.75 + 0.25 * signal.level : 0.85) : 0
      wash += (washTarget - wash) * k(500)
      const floorTarget = playing ? FLOOR[mood] + (live ? 0.35 * signal.bass : 0) : 0.05
      floor += (floorTarget - floor) * k(200)
      frame.house += ((playing ? 0 : 1) - frame.house) * k(700)
      // The screen stays within a narrow range while music plays; it breathes, it does not blink.
      const wallTarget = !playing ? 0.5 : live ? 0.74 + 0.26 * signal.level : 0.88
      wall += (wallTarget - wall) * k(220)

      frame.wash = wash * dim
      frame.floor = floor * dim
      frame.wall = wall * (0.4 + 0.6 * dim)
      return frame
    }
  }
}
