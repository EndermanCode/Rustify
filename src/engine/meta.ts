// Names and covers for tracks the shared playback state only mentions by uri. That is the case
// whenever another device (phone, desktop app) is the one playing: its state carries no titles.
// The details come from the metadata service the web player itself uses for the tracks it plays.

import { idToHex } from '../core/ids'
import { trackFromMetadata } from '../core/mappers'
import type { Track } from '../core/protocol'
import { pageFetch, session } from './net'

const HOST = 'https://spclient.wg.spotify.com'
const MAX_PARALLEL = 3
const MAX_CACHED = 600
const RETRY_AFTER_MS = 60_000
/** After this many failures in a row nothing is asked for a while, instead of hammering the service. */
const GIVE_UP_AFTER = 4
const PAUSE_MS = 5 * 60_000

const cache = new Map<string, Track>()
const failedAt = new Map<string, number>()
const waiting: string[] = []
const loading = new Set<string>()
let failures = 0
let pausedUntil = 0
let onLoaded: () => void = () => {}
let onProblem: (status: number | string) => void = () => {}

export function configure(handlers: { loaded(): void; problem(status: number | string): void }): void {
  onLoaded = handlers.loaded
  onProblem = handlers.problem
}

export const lookup = (uri: string): Track | undefined => cache.get(uri)

async function load(uri: string): Promise<void> {
  try {
    const hex = idToHex(uri.split(':').at(-1) ?? '')
    if (!hex || !session.spHeaders) throw new Error('not ready')
    const res = await pageFetch(`${HOST}/metadata/4/track/${hex}?market=from_token`, { headers: { ...session.spHeaders, accept: 'application/json' } })
    if (!res.ok) throw new Error(String(res.status))
    const track = trackFromMetadata(await res.json(), uri)
    if (!track) throw new Error('unexpected answer')
    if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value!)
    cache.set(uri, track)
    failures = 0
    onLoaded()
  } catch (err) {
    failedAt.set(uri, Date.now())
    if (++failures >= GIVE_UP_AFTER) {
      failures = 0
      pausedUntil = Date.now() + PAUSE_MS
      waiting.length = 0
    }
    onProblem(err instanceof Error ? err.message : String(err))
  }
}

function pump(): void {
  while (loading.size < MAX_PARALLEL && waiting.length > 0) {
    const uri = waiting.shift()!
    loading.add(uri)
    void load(uri).finally(() => {
      loading.delete(uri)
      pump()
    })
  }
}

/** Asks for the details of these tracks, most important first. Known and pending ones are skipped. */
export function want(uris: string[]): void {
  const now = Date.now()
  if (now < pausedUntil) return
  // Only what is wanted now stays queued: after a track change the old queue no longer matters.
  waiting.length = 0
  for (const uri of uris) {
    if (cache.has(uri) || loading.has(uri) || waiting.includes(uri)) continue
    if (now - (failedAt.get(uri) ?? 0) < RETRY_AFTER_MS) continue
    waiting.push(uri)
  }
  pump()
}
