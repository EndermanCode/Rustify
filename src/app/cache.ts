// What was loaded before, kept for showing again at once: within a session so that going back to a view
// does not start it from nothing, and across sessions because Spotify's own page needs several seconds
// after a start before it can answer anything.

import { createKeeper } from '../core/keep'
import type { Entity, TrackList } from '../core/protocol'

const LIBRARY_KEY = 'reskin.library'
const VIEWS_KEY = 'reskin.views'
/** How many views (lists and artists) are kept across sessions, and how large they may be together. */
const VIEWS_STORED = 8
const VIEWS_STORED_CHARS = 600_000

function read<T>(key: string, fits: (stored: unknown) => stored is T): T | null {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    return fits(stored) ? stored : null
  } catch {
    return null
  }
}

/** The library as it was when the app last ran with someone logged in; null if nobody was. */
export const rememberedLibrary: Entity[] | null = read(LIBRARY_KEY, (stored): stored is Entity[] => Array.isArray(stored))

/** Null forgets the library and everything else kept of the account, for when the user logs out. */
export function rememberLibrary(items: Entity[] | null): void {
  try {
    if (items) localStorage.setItem(LIBRARY_KEY, JSON.stringify(items))
    else {
      localStorage.removeItem(LIBRARY_KEY)
      localStorage.removeItem(VIEWS_KEY)
      views.clear()
      small.clear()
      opened.clear()
    }
  } catch {
    // Without storage the next start simply loads as before.
  }
}

// Lyrics and clips change with every track. Kept apart, they cannot push the lists out.
const views = createKeeper(160)
const small = createKeeper(240)
const lasting = (key: string): boolean => key.startsWith('lyrics:') || key.startsWith('clip:')
const keeperOf = (key: string) => (lasting(key) ? small : views)

/** A view counts as fresh this long: going back to it shows it without asking Spotify again. */
const FRESH_MS = 60_000

// Views as they first arrived, the latest last; these are what is kept across sessions.
const opened = new Map<string, unknown>()
let storing: ReturnType<typeof setTimeout> | undefined

function storeViews(): void {
  clearTimeout(storing)
  storing = setTimeout(() => {
    let entries = [...opened].slice(-VIEWS_STORED)
    let text = JSON.stringify(entries)
    // Rather fewer views than none: a very long album must not use up what the settings need.
    while (text.length > VIEWS_STORED_CHARS && entries.length > 1) {
      entries = entries.slice(1)
      text = JSON.stringify(entries)
    }
    try {
      if (text.length <= VIEWS_STORED_CHARS) localStorage.setItem(VIEWS_KEY, text)
    } catch {
      // Storage is full, most likely from a large background picture; then nothing is kept.
    }
  }, 1500)
}

for (const [key, data] of read(VIEWS_KEY, (stored): stored is [string, unknown][] => Array.isArray(stored)) ?? []) {
  if (typeof key !== 'string' || !data || typeof data !== 'object') continue
  opened.set(key, data)
  // Received at an unknown time: shown at once, and looked up again.
  views.set(key, data, 0)
}

/** Answers already received, shown again at once. */
export const cache = {
  /** The answer kept under `key`; undefined if there is none. An answer can itself be null. */
  get: <T>(key: string): T | undefined => keeperOf(key).get<T>(key),
  /** Whether the answer is recent enough to be shown without asking again. Lyrics and clips do not change. */
  fresh(key: string): boolean {
    const at = keeperOf(key).receivedAt(key)
    return at > 0 && (lasting(key) || Date.now() - at < FRESH_MS)
  },
  /** Keeps an answer that was just received. */
  set(key: string, data: unknown): void {
    keeperOf(key).set(key, data, Date.now())
    if (!key.startsWith('spotify:')) return
    opened.delete(key)
    opened.set(key, data)
    if (opened.size > VIEWS_STORED) opened.delete(opened.keys().next().value!)
    storeViews()
  },
  /** Changes a kept answer where it is, as when more of a list arrives or a track is taken out of it. */
  update: <T>(key: string, change: (data: T) => T): void => keeperOf(key).update(key, change),
  /** Marks an answer as out of date: it is still shown, but looked up again the next time it is wanted. */
  expire: (key: string): void => keeperOf(key).expire(key),
  subscribe: (key: string, listener: () => void): (() => void) => keeperOf(key).subscribe(key, listener)
}

/** Whether something kept is a list of tracks, as opposed to an artist or a search. */
export const isTrackList = (data: unknown): data is TrackList =>
  !!data && typeof data === 'object' && Array.isArray((data as TrackList).tracks) && typeof (data as TrackList).covered === 'number' && typeof (data as TrackList).total === 'number'
