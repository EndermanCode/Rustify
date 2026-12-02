// What the music is doing, as a lighting desk wants to know it: how loud it is, where the beats fall
// and how much is going on. It is worked out from the sound by the desktop shell (the `stage` module of
// the `rustify-loopback` crate); this is the form it has here.

/** 0 is a quiet passage, 1 a song in motion, 2 everything at once. */
export type Mood = 0 | 1 | 2

export interface StageSignal {
  /** The music can be heard. Without that there is nothing to react to, only time passing. */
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
