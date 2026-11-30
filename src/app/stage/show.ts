// The show as it runs in this window: the lighting desk, fed with the music and with what the player is
// doing, and whoever draws what it decides.

import type { Rgb } from '../../core/accent'
import { createRig, type RigFrame, type Show } from '../../core/rig'
import { subscribe } from './signal'

export interface Scene {
  playing: boolean
  /** Somebody is talking instead of a song playing. */
  speaking: boolean
  show: Show
}

/** @param dt milliseconds since the frame before */
export type ShowWatcher = (frame: RigFrame, scene: Scene, dt: number) => void

const rig = createRig()
const watchers = new Set<ShowWatcher>()
let scene: Scene = { playing: false, speaking: false, show: 'full' }
let palette: readonly Rgb[] = []
let unsubscribe: (() => void) | undefined

export function setScene(next: Scene): void {
  scene = next
}

/** The colours the lamps take, the main one first; they come from the cover of what is playing. */
export function setPalette(colors: readonly Rgb[]): void {
  palette = colors
}

/** A new song begins: the lights dip and come up again. Nothing happens while nobody is looking. */
export function cue(): void {
  if (watchers.size > 0) rig.cue()
}

/** Calls `watcher` once per frame with what the stage looks like, until what is returned is called. */
export function watchShow(watcher: ShowWatcher): () => void {
  watchers.add(watcher)
  unsubscribe ??= subscribe((signal, dt) => {
    const frame = rig.step({ ...scene, signal, palette }, dt)
    watchers.forEach((w) => w(frame, scene, dt))
  })
  return () => {
    watchers.delete(watcher)
    if (watchers.size === 0) {
      unsubscribe?.()
      unsubscribe = undefined
    }
  }
}
