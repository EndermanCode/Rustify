// Changes to the user's playlists and liked songs.
//
// The web player makes these changes through GraphQL "mutations" it only loads the first time they are
// needed, so there is no earlier request of the page to repeat. Each operation is identified by a hash
// that is written into the page's scripts; it is read from there. For playlists the older playlist
// service is the fallback.

import { pageFetch, session } from './net'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

const WG = 'https://spclient.wg.spotify.com'
const DEFINITION = /"([A-Za-z0-9_]+)","(?:query|mutation)","([0-9a-f]{64})"/g
const RESCAN_AFTER_MS = 30_000

const hashes = new Map<string, string>()
const scanned = new Set<string>()
let lastScan = 0
let report: (message: string, data?: unknown) => void = () => {}

export function configure(log: (message: string, data?: unknown) => void): void {
  report = log
}

/** Addresses of the scripts the page has loaded so far. */
export function scriptUrls(): string[] {
  const urls = new Set<string>()
  for (const script of document.querySelectorAll<HTMLScriptElement>('script[src]')) urls.add(script.src)
  for (const entry of performance.getEntriesByType('resource')) if (/\.js(\?|$)/.test(entry.name)) urls.add(entry.name)
  return [...urls].filter((url) => /^https:\/\/[^/]*(spotifycdn\.com|spotify\.com|scdn\.co)\//.test(url))
}

/** The text of one of the page's scripts. The browser already has these files; this reads them from its cache. */
export const scriptText = async (url: string): Promise<string> => (await pageFetch(url, { cache: 'force-cache' })).text()

/** Reads the operation hashes out of the page's scripts that have not been looked at yet. */
async function scan(): Promise<void> {
  lastScan = Date.now()
  const fresh = scriptUrls().filter((url) => !scanned.has(url))
  await Promise.all(
    fresh.map(async (url) => {
      scanned.add(url)
      try {
        for (const match of (await scriptText(url)).matchAll(DEFINITION)) hashes.set(match[1], match[2])
      } catch {
        /* a script that cannot be read simply contributes nothing */
      }
    })
  )
}

async function hashOf(op: string): Promise<string | null> {
  const used: unknown = session.templates[op]?.body?.extensions?.persistedQuery?.sha256Hash
  if (typeof used === 'string') return used
  if (!hashes.has(op) && (scanned.size === 0 || Date.now() - lastScan > RESCAN_AFTER_MS)) await scan()
  return hashes.get(op) ?? null
}

/** Runs one of the page's GraphQL operations that the page itself has not necessarily run yet. */
async function graphql(op: string, variables: Json): Promise<Json> {
  const base = Object.values(session.templates)[0]
  if (!base || !session.gqlHeaders) throw new Error('Spotify-Sitzung noch nicht bereit')
  const hash = await hashOf(op)
  if (!hash) throw new Error('operation unknown')
  const body = structuredClone(base.body)
  body.operationName = op
  body.variables = variables
  body.extensions = { ...body.extensions, persistedQuery: { version: 1, sha256Hash: hash } }
  const res = await pageFetch(base.url, {
    method: 'POST',
    headers: { ...session.gqlHeaders, 'content-type': 'application/json;charset=UTF-8' },
    body: JSON.stringify(body)
  })
  if (!res.ok) throw new Error(`status ${res.status}`)
  const json = await res.json()
  if (Array.isArray(json?.errors) && json.errors.length > 0) throw new Error(String(json.errors[0]?.message ?? 'rejected').slice(0, 120))
  return json?.data
}

/** One change to a playlist through the playlist service. */
async function playlistService(playlistUri: string, op: Json): Promise<void> {
  if (!session.spHeaders) throw new Error('Spotify-Sitzung noch nicht bereit')
  const res = await pageFetch(`${WG}/playlist/v2/playlist/${playlistUri.split(':').at(-1)}/changes`, {
    method: 'POST',
    headers: { ...session.spHeaders, accept: 'application/json', 'content-type': 'application/json;charset=UTF-8' },
    body: JSON.stringify({ deltas: [{ ops: [op], info: { source: { client: 'WEB_PLAYER' } } }], wantResultingRevisions: false, wantSyncResult: false, nonces: [] })
  })
  if (!res.ok) throw new Error(`status ${res.status}`)
}

const text = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** Tries the ways in order; the first that works wins. What failed is logged, for diagnosis. */
async function firstThatWorks(what: string, ways: [string, () => Promise<unknown>][]): Promise<void> {
  const failed: Record<string, string> = {}
  for (const [name, run] of ways) {
    try {
      await run()
      report(what, { via: name, failed })
      return
    } catch (err) {
      failed[name] = text(err)
    }
  }
  report(what + ' failed', failed)
  throw new Error('Spotify hat die Änderung nicht angenommen.')
}

export function playlistAdd(playlistUri: string, trackUris: string[]): Promise<void> {
  return firstThatWorks('playlist add', [
    ['graphql', () => graphql('addToPlaylist', { uris: trackUris, playlistUri, newPosition: { moveType: 'BOTTOM_OF_PLAYLIST', fromUid: null } })],
    [
      'service',
      () =>
        playlistService(playlistUri, {
          kind: 'ADD',
          add: { items: trackUris.map((uri) => ({ uri, attributes: { timestamp: String(Date.now()), formatAttributes: [], availableSignals: [] } })), addLast: true }
        })
    ]
  ])
}

/**
 * @param items the entries to remove. With a `uid` exactly that entry goes; without, the fallback
 *   removes every entry of the track.
 */
export function playlistRemove(playlistUri: string, items: { uri: string; uid?: string }[]): Promise<void> {
  const uids = items.map((item) => item.uid).filter((uid): uid is string => !!uid)
  const ways: [string, () => Promise<unknown>][] = []
  if (uids.length === items.length) ways.push(['graphql', () => graphql('removeFromPlaylist', { playlistUri, uids })])
  ways.push(['service', () => playlistService(playlistUri, { kind: 'REM', rem: { items: items.map(({ uri }) => ({ uri })), itemsAsKey: true } })])
  return firstThatWorks('playlist remove', ways)
}

/** What this app itself just changed, which Spotify's answers may take a moment to reflect. */
const justSet = new Map<string, { liked: boolean; at: number }>()
const SETTLE_MS = 20_000

function remember(uris: string[], liked: boolean): void {
  const at = Date.now()
  for (const [uri, entry] of justSet) if (at - entry.at > SETTLE_MS) justSet.delete(uri)
  for (const uri of uris) justSet.set(uri, { liked, at })
}

export const likedAdd = (uris: string[]): Promise<void> =>
  firstThatWorks('liked add', [
    ['graphql', () => graphql('addToLibrary', { uris })],
    ['graphql-v2', () => graphql('addToLibrary', { libraryItemUris: uris })]
  ]).then(() => remember(uris, true))

export const likedRemove = (uris: string[]): Promise<void> =>
  firstThatWorks('liked remove', [
    ['graphql', () => graphql('removeFromLibrary', { uris })],
    ['graphql-v2', () => graphql('removeFromLibrary', { libraryItemUris: uris })]
  ]).then(() => remember(uris, false))

let lookupReported = false

/** Whether each of the tracks is among the liked songs, asked the way the page asks for its own buttons. */
export async function liked(uris: string[]): Promise<boolean[]> {
  const now = Date.now()
  const fresh = (uri: string): boolean | undefined => {
    const entry = justSet.get(uri)
    return entry && now - entry.at <= SETTLE_MS ? entry.liked : undefined
  }
  const ask = uris.filter((uri) => fresh(uri) === undefined)
  const answers = new Map<string, boolean>()
  if (ask.length > 0) {
    let lookup: Json
    try {
      lookup = (await graphql('areEntitiesInLibrary', { uris: ask }))?.lookup
    } catch (err) {
      if (!lookupReported) report('liked lookup failed', { error: text(err) })
      lookupReported = true
      throw new Error('Spotify hat nicht verraten, ob der Titel bei den Lieblingssongs ist.')
    }
    const saved: unknown[] = Array.isArray(lookup) ? lookup.map((entry: Json) => entry?.data?.saved) : []
    if (saved.length !== ask.length || saved.some((value) => typeof value !== 'boolean')) {
      // Only the names of the fields, to see what Spotify sends instead.
      if (!lookupReported) report('liked lookup unreadable', { entries: saved.length, asked: ask.length, fields: Object.keys(lookup?.[0]?.data ?? lookup?.[0] ?? {}) })
      lookupReported = true
      throw new Error('Spotify hat nicht verraten, ob der Titel bei den Lieblingssongs ist.')
    }
    ask.forEach((uri, i) => answers.set(uri, saved[i] as boolean))
  }
  return uris.map((uri) => fresh(uri) ?? answers.get(uri)!)
}
