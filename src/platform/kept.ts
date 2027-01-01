// What the app keeps from one run to the next: the settings, the library and the lists opened last,
// what was playing, and the background picture. In the app the desktop shell keeps them as files; in a plain browser
// they go to the browser's storage.
//
// Everything is fetched once, before the UI draws anything, so that the rest of the app can read it
// as if it had always been there.

import { invoke } from '@tauri-apps/api/core'
import { createQueue } from '../core/turns'
import { note } from './log'

export type Kind = 'settings' | 'library' | 'views' | 'player'

interface Kept {
  settings: unknown
  library: unknown
  views: unknown
  /** What was playing when the app was last open. */
  player: unknown
  /** Address of the background picture, to show it; null if there is none. */
  background: string | null
}

const NATIVE = '__TAURI_INTERNALS__' in window
/** Where the same things were before the shell kept them, and where the browser preview still has them. */
const BROWSER_KEY: Record<Kind, string> = { settings: 'reskin.settings', library: 'reskin.library', views: 'reskin.views', player: 'reskin.player' }
const BROWSER_BACKGROUND = 'reskin.background'

let kept: Kept = { settings: null, library: null, views: null, player: null, background: null }

function inBrowser(kind: Kind): unknown {
  try {
    return JSON.parse(localStorage.getItem(BROWSER_KEY[kind]) ?? 'null')
  } catch {
    return null
  }
}

function forgetInBrowser(kinds: Kind[]): void {
  try {
    for (const kind of kinds) localStorage.removeItem(BROWSER_KEY[kind])
  } catch {
    /* nothing kept, nothing to forget */
  }
}

async function pictureFrom(dataUrl: string): Promise<Blob> {
  return (await fetch(dataUrl)).blob()
}

/** What `kind` was kept as; null if nothing was. Only after `loadKept` has finished. */
export const keptAs = (kind: Kind): unknown => kept[kind]
export const keptBackground = (): string | null => kept.background

/** Fetches everything that was kept. The app waits for this before it starts. */
export async function loadKept(): Promise<void> {
  if (!NATIVE) {
    let background: string | null = null
    try {
      background = localStorage.getItem(BROWSER_BACKGROUND)
    } catch {
      /* no storage, no picture */
    }
    kept = { settings: inBrowser('settings'), library: inBrowser('library'), views: inBrowser('views'), player: inBrowser('player'), background }
    return
  }
  try {
    const [files, picture] = await Promise.all([invoke<{ settings: unknown; library: unknown; views: unknown; player: unknown; background: boolean }>('store_load'), invoke<ArrayBuffer>('background_get')])
    kept = { settings: files.settings, library: files.library, views: files.views, player: files.player, background: picture.byteLength > 0 ? URL.createObjectURL(new Blob([picture], { type: 'image/jpeg' })) : null }
  } catch (err) {
    // Without what was kept the app starts as if for the first time, which beats not starting.
    note('kept things could not be read', String(err))
    return
  }
  // If this fails, what was in the browser's storage stays there and is moved at the next start.
  await moveOver().catch((err) => note('kept things could not be moved over', String(err)))
}

/**
 * Versions of the app before this one kept everything in the window's browser storage. What is still
 * there is handed to the shell once and then removed, so that an update does not cost anyone their
 * settings.
 */
async function moveOver(): Promise<void> {
  const old = inBrowser('settings') as { background?: unknown } | null
  if (kept.settings === null && old && typeof old === 'object') {
    const { background, ...settings } = old
    // Waited for, unlike an ordinary save: the old copy is only let go of once the new one is safe.
    await invoke('store_save', { kind: 'settings', json: JSON.stringify(settings) })
    kept.settings = settings
    if (typeof background === 'string' && background.startsWith('data:') && kept.background === null) {
      kept.background = await saveBackground(await pictureFrom(background))
    }
  }
  if (kept.library === null) {
    const library = inBrowser('library')
    if (Array.isArray(library)) {
      await invoke('store_save', { kind: 'library', json: JSON.stringify(library) })
      kept.library = library
    }
  }
  forgetInBrowser(['settings', 'library', 'views'])
}

// The shell works on several calls at once, in no particular order. Two versions of the settings sent
// right after each other could end up with the older one on disk, so each waits for the one before it.
const inTurn = createQueue()
/** The latest of each kind that is still waiting for its turn; what it replaced need not be written at all. */
const due = new Map<Kind, string>()

/** Keeps `value` as `kind`, and says when it is safely there. Fails if it cannot be kept. */
export async function saveNow(kind: Kind, value: unknown): Promise<void> {
  kept[kind] = value
  const json = JSON.stringify(value)
  if (!NATIVE) return localStorage.setItem(BROWSER_KEY[kind], json)
  due.set(kind, json)
  return inTurn(async () => {
    const latest = due.get(kind)
    // Written along with an earlier turn already, or forgotten since.
    if (latest === undefined) return
    due.delete(kind)
    await invoke('store_save', { kind, json: latest })
  })
}

/** Keeps `value` as `kind`. Returns at once; should the keeping fail, that is noted and nothing else happens. */
export function save(kind: Kind, value: unknown): void {
  // In the browser the storage may be full or not there; then the next start simply begins without it.
  saveNow(kind, value).catch((err) => note('could not keep', { kind, error: String(err) }))
}

/** Forgets the library and the lists, for when the user logs out. */
export function forgetAccount(): void {
  kept.library = kept.views = kept.player = null
  if (NATIVE) {
    for (const kind of ['library', 'views', 'player'] as const) due.delete(kind)
    // In turn as well, so that nothing of the account is written again after it.
    inTurn(() => invoke('store_forget_account')).catch((err) => note('could not forget', String(err)))
  } else forgetInBrowser(['library', 'views', 'player'])
}

/**
 * Keeps a background picture, or with null takes the kept one away. Gives the address to show it by.
 * Fails if the picture cannot be kept.
 */
export async function saveBackground(picture: Blob | null): Promise<string | null> {
  if (NATIVE) {
    await invoke('background_set', picture ? new Uint8Array(await picture.arrayBuffer()) : new Uint8Array())
    if (kept.background) URL.revokeObjectURL(kept.background)
    kept.background = picture ? URL.createObjectURL(picture) : null
    return kept.background
  }
  if (!picture) {
    localStorage.removeItem(BROWSER_BACKGROUND)
    return (kept.background = null)
  }
  const dataUrl = await new Promise<string>((done, fail) => {
    const reader = new FileReader()
    reader.onload = () => done(String(reader.result))
    reader.onerror = () => fail(reader.error)
    reader.readAsDataURL(picture)
  })
  // Throws if the browser's storage has no room for it.
  localStorage.setItem(BROWSER_BACKGROUND, dataUrl)
  return (kept.background = dataUrl)
}
