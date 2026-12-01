// Which playlists already hold a track.
//
// Spotify's page has no question for that which is known to work here, so the playlists themselves are
// read, a hundred entries at a time, and what was read is kept for a while.

import type { Track } from '../core/protocol'

interface Page {
  tracks: Track[]
  total: number
}

interface Known {
  at: number
  /** Track uri to the uids of its entries; a track can be in a playlist more than once. */
  entries: Map<string, string[]>
}

const KEEP_MS = 10 * 60_000
const PAGE = 100
/** Longer playlists are left alone rather than read in dozens of requests. */
const MAX_PAGES = 30
const AT_ONCE = 3

const known = new Map<string, Known>()
const loading = new Map<string, Promise<Known>>()
let readPage: (playlistUri: string, offset: number) => Promise<Page> = () => Promise.reject(new Error('not configured'))

export function configure(read: typeof readPage): void {
  readPage = read
}

async function read(playlistUri: string): Promise<Known> {
  const entries = new Map<string, string[]>()
  for (let offset = 0, total = Infinity; offset < total; offset += PAGE) {
    if (offset >= MAX_PAGES * PAGE) throw new Error('playlist too long')
    const page = await readPage(playlistUri, offset)
    total = page.total
    for (const track of page.tracks) {
      const uids = entries.get(track.uri) ?? []
      if (track.uid) uids.push(track.uid)
      entries.set(track.uri, uids)
    }
  }
  return { at: Date.now(), entries }
}

function load(playlistUri: string): Promise<Known> {
  const have = known.get(playlistUri)
  if (have && Date.now() - have.at < KEEP_MS) return Promise.resolve(have)
  let job = loading.get(playlistUri)
  if (!job) {
    job = read(playlistUri)
      .then((result) => {
        known.set(playlistUri, result)
        return result
      })
      .finally(() => loading.delete(playlistUri))
    loading.set(playlistUri, job)
  }
  return job
}

export async function containing(trackUri: string, playlistUris: string[]): Promise<Record<string, boolean>> {
  const out: Record<string, boolean> = {}
  const check = async (uri: string): Promise<void> => {
    try {
      out[uri] = (await load(uri)).entries.has(trackUri)
    } catch {
      /* a playlist that cannot be read is left out of the answer */
    }
  }
  const [first, ...rest] = playlistUris
  if (first === undefined) return out
  // The first one alone: it may have to make the page show a playlist before the others can be asked for.
  await check(first)
  const queue = [...rest]
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let uri = queue.shift(); uri !== undefined; uri = queue.shift()) await check(uri)
    })
  )
  return out
}

/** The uids of a track's entries in a playlist, if the playlist has been read. */
export const uidsOf = (playlistUri: string, trackUri: string): string[] => known.get(playlistUri)?.entries.get(trackUri) ?? []

/** Keeps what is known in step with a change this app made itself. */
export function noteAdded(playlistUri: string, trackUris: string[]): void {
  const have = known.get(playlistUri)
  if (!have) return
  // The new entries' uids are not known; the playlist is read again when one is needed.
  for (const uri of trackUris) if (!have.entries.has(uri)) have.entries.set(uri, [])
}

export function noteRemoved(playlistUri: string, items: { uri: string; uid?: string }[]): void {
  const have = known.get(playlistUri)
  if (!have) return
  for (const { uri, uid } of items) {
    const left = uid ? (have.entries.get(uri) ?? []).filter((other) => other !== uid) : []
    if (left.length > 0) have.entries.set(uri, left)
    else have.entries.delete(uri)
  }
}
