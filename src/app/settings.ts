// The user's preferences, kept in this window's local storage.

import { useSyncExternalStore } from 'react'
import type { Show } from '../core/rig'

export interface Settings {
  showClock: boolean
  clockStyle: 'bold' | 'light' | 'condensed' | 'serif'
  clockSize: 's' | 'm' | 'l'
  clockSeconds: boolean
  clockDate: boolean
  lyricSize: 's' | 'm' | 'l'
  /** Tint the interface with the dominant colour of the current cover. */
  accentFromCover: boolean
  /** Own background picture as a data URL; null shows the blurred cover. */
  background: string | null
  /** What a wide window shows to the right of the browsing views. */
  sidePanel: 'off' | 'queue' | 'lyrics' | 'cover'
  /** Show a track's looping video clip on the screen in Now Playing, in place of the cover. */
  showClip: boolean
  /** How much the lights in Now Playing do: nothing, follow the music with restraint, or everything. Off until chosen. */
  lightShow: Exclude<Show, 'still'>
  /** How clear the glass surfaces are: 0 is the frosted default, 1 is nearly clear glass. */
  glass: number
  /** Closing the window keeps the music playing; the tray icon brings the window back. */
  closeToTray: boolean
  /** Which releases the app offers as updates: only the stable ones, or the dev releases as well. */
  updateChannel: 'stable' | 'dev'
}

const KEY = 'reskin.settings'
const DEFAULTS: Settings = { showClock: true, clockStyle: 'bold', clockSize: 'm', clockSeconds: false, clockDate: true, lyricSize: 'm', accentFromCover: true, background: null, showClip: true, lightShow: 'off', glass: 0, sidePanel: 'off', closeToTray: false, updateChannel: 'stable' }

function load(): Settings {
  try {
    // `?set={"clockStyle":"serif"}` tries settings out in the browser preview without storing them.
    const preview = new URLSearchParams(location.search).get('set')
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>), ...(preview ? (JSON.parse(preview) as Partial<Settings>) : {}) }
  } catch {
    return DEFAULTS
  }
}

let current = load()
const listeners = new Set<() => void>()

/** Writes the settings to storage again; needed after the storage was wiped by a session reset. */
export function persistSettings(): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(current))
    return true
  } catch {
    // Storage full, most likely because of a very large background picture.
    return false
  }
}

export function updateSettings(patch: Partial<Settings>): boolean {
  const previous = current
  current = { ...current, ...patch }
  if (!persistSettings()) {
    current = previous
    return false
  }
  listeners.forEach((listener) => listener())
  return true
}

export const getSettings = (): Settings => current

/** Shows a glass level without storing it, so it can follow a drag; storing happens on release. */
export function applyGlass(glass: number): void {
  document.documentElement.style.setProperty('--glass', String(Math.min(1, Math.max(0, glass))))
}

applyGlass(current.glass)

export function useSettings(): Settings {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => current
  )
}

const MAX_EDGE = 2560

/** Reads a picture file and scales it down to something that fits into storage. */
export async function backgroundFromFile(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  return canvas.toDataURL('image/jpeg', 0.86)
}
