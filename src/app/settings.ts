// The user's preferences. They are kept by the shell, so that resetting the Spotify session leaves them alone.

import { useSyncExternalStore } from 'react'
import { keptAs, keptBackground, save, saveBackground, saveNow } from '../platform/kept'

export interface Settings {
  showClock: boolean
  clockStyle: 'bold' | 'light' | 'condensed' | 'serif'
  clockSize: 's' | 'm' | 'l'
  clockSeconds: boolean
  clockDate: boolean
  lyricSize: 's' | 'm' | 'l'
  /** Tint the interface with the dominant colour of the current cover. */
  accentFromCover: boolean
  /** Address of the user's own background picture; null shows the blurred cover. Changed with `setBackground`. */
  background: string | null
  /** What a wide window shows to the right of the browsing views. */
  sidePanel: 'off' | 'queue' | 'lyrics' | 'cover'
  /** How Now Playing is laid out: the picture filling the window with the lyrics over it, or the stage with its LED screen. */
  stageLayout: 'spotlight' | 'stage'
  /** In the spotlight layout, show the line being sung in place of the covers. */
  spotLyrics: boolean
  /** Show a track's looping video clip on the screen in Now Playing, in place of the cover. */
  showClip: boolean
  /** How clear the glass surfaces are: 0 is the frosted default, 1 is nearly clear glass. */
  glass: number
  /** Closing the window keeps the music playing; the tray icon brings the window back. */
  closeToTray: boolean
  /** Which releases the app offers as updates: only the stable ones, or the dev releases as well. */
  updateChannel: 'stable' | 'dev'
  /** What talks to Spotify: Rustify's own engine in Rust, or Spotify's web player in a hidden window. The shell reads it when it starts. */
  engine: 'native' | 'web'
  /** How loud this app was last, 0 to 1, to be that loud again after a start; null before it is known. */
  volume: number | null
}

const DEFAULTS: Settings = { showClock: true, clockStyle: 'bold', clockSize: 'm', clockSeconds: false, clockDate: true, lyricSize: 'm', stageLayout: 'spotlight', spotLyrics: true, accentFromCover: true, background: null, showClip: true, glass: 0, sidePanel: 'off', closeToTray: false, updateChannel: 'stable', engine: 'native', volume: null }

function load(): Settings {
  const kept = keptAs('settings')
  let preview: Partial<Settings> = {}
  try {
    // `?set={"clockStyle":"serif"}` tries settings out in the browser preview without storing them.
    const set = new URLSearchParams(location.search).get('set')
    if (set) preview = JSON.parse(set) as Partial<Settings>
  } catch {
    // A switch that cannot be read is no switch.
  }
  // The picture is kept apart from the rest; what is here is the address to show it by.
  return { ...DEFAULTS, ...(kept && typeof kept === 'object' ? (kept as Partial<Settings>) : {}), background: keptBackground(), ...preview }
}

let current = load()
const listeners = new Set<() => void>()

export function updateSettings(patch: Partial<Settings>): boolean {
  current = { ...current, ...patch }
  // Everything but the picture, which is a file of its own.
  save('settings', { ...current, background: undefined })
  listeners.forEach((listener) => listener())
  return true
}

/** Takes another engine for the next start. Done once that is on disk, where the shell looks for it; fails if it cannot be kept. */
export async function keepEngine(engine: Settings['engine']): Promise<void> {
  const before = current.engine
  current = { ...current, engine }
  try {
    await saveNow('settings', { ...current, background: undefined })
  } catch (err) {
    current = { ...current, engine: before }
    throw err
  }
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

/** Reads a picture file and scales it down to what a screen can show. */
async function scaled(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  return new Promise((done, fail) => canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error('no picture'))), 'image/jpeg', 0.86))
}

/**
 * Makes a picture file the background, or with null goes back to the cover of what is playing. Fails
 * if the file is no picture or cannot be kept.
 */
export async function setBackground(file: File | null): Promise<void> {
  const background = await saveBackground(file ? await scaled(file) : null)
  current = { ...current, background }
  listeners.forEach((listener) => listener())
}
