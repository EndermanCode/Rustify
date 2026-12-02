// The show as it runs in this window: the lighting desk, fed with the music and with what the player is
// doing, and whoever draws what it decides.

import type { Rgb } from '../../core/accent'
import { createRig, type RigFrame, type Show } from '../../core/rig'
import type { StageSignal } from '../../core/signal'
import { subscribe } from './signal'

export interface Scene {
  playing: boolean
  /** Somebody is talking instead of a song playing. */
  speaking: boolean
  show: Show
}

/** @param dt milliseconds since the frame before */
export type ShowWatcher = (frame: RigFrame, scene: Scene, dt: number) => void

/** With the show switched off nothing on the stage moves; after this long everything has come to rest. */
const AT_REST_MS = 4000

const rig = createRig()
const watchers = new Set<ShowWatcher>()
let scene: Scene = { playing: false, speaking: false, show: 'full' }
let palette: readonly Rgb[] = []
let unsubscribe: (() => void) | undefined
let restingFor = 0

function onFrame(signal: StageSignal, dt: number): void {
  const frame = rig.step({ playing: scene.playing, speaking: scene.speaking, show: scene.show, signal, palette }, dt)
  watchers.forEach((w) => w(frame, scene, dt))
  // A show that is off settles into one picture and stays there. Working that picture out again
  // sixty times a second would keep the whole window busy for nothing, so the frames stop until
  // something about the scene changes.
  restingFor = scene.show === 'off' ? restingFor + dt : 0
  if (restingFor > AT_REST_MS) {
    unsubscribe?.()
    unsubscribe = undefined
  }
}

/** Has the stage worked out anew, after something about it changed or somebody came to watch. */
function wake(): void {
  restingFor = 0
  if (watchers.size > 0) unsubscribe ??= subscribe(onFrame)
}

export function setScene(next: Scene): void {
  scene = next
  wake()
}

/** The colours the lamps take, the main one first; they come from the cover of what is playing. */
export function setPalette(colors: readonly Rgb[]): void {
  palette = colors
  wake()
}

/** A new song begins: the lights dip and come up again. Nothing happens while nobody is looking. */
export function cue(): void {
  if (watchers.size > 0) rig.cue()
  wake()
}

/** Calls `watcher` once per frame with what the stage looks like, until what is returned is called. */
export function watchShow(watcher: ShowWatcher): () => void {
  watchers.add(watcher)
  wake()
  return () => {
    watchers.delete(watcher)
    if (watchers.size === 0) {
      unsubscribe?.()
      unsubscribe = undefined
    }
  }
}
