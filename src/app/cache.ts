// What the last session knew, kept so the next start has something to show at once: Spotify's own page
// needs several seconds before it can answer anything.

import type { Entity } from '../core/protocol'

const KEY = 'reskin.library'

function read(): Entity[] | null {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    return Array.isArray(stored) ? (stored as Entity[]) : null
  } catch {
    return null
  }
}

/** The library as it was when the app last ran with someone logged in; null if nobody was. */
export const rememberedLibrary: Entity[] | null = read()

/** Null forgets the library, for when the user logs out. */
export function rememberLibrary(items: Entity[] | null): void {
  try {
    if (items) localStorage.setItem(KEY, JSON.stringify(items))
    else localStorage.removeItem(KEY)
  } catch {
    // Without storage the next start simply loads as before.
  }
}

const MEMORY_LIMIT = 80
const memory = new Map<string, unknown>()

/** Answers already received in this session, shown again at once while a fresh one is fetched. */
export const answers = {
  has: (key: string): boolean => memory.has(key),
  get: (key: string): unknown => memory.get(key),
  set(key: string, value: unknown): void {
    memory.delete(key)
    memory.set(key, value)
    if (memory.size > MEMORY_LIMIT) memory.delete(memory.keys().next().value!)
  }
}
