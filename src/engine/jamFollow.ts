// Playing along in someone else's Jam. Spotify hands the host's playback to every member's device as a
// Connect "transfer" from a virtual device `social-connect-…`, and later changes (pause, seek, skip) as
// ordinary commands from it. Spotify's own apps follow those; the web player this app builds on has no
// Jams, and does not reliably. So every such command is listened in on, and a moment later it is checked
// whether this device really does what the host does. If not, the app does it itself: starts the host's
// track at the host's position, pauses or resumes, seeks.

import { hostPlayback, hostPosition, type HostPlayback } from '../core/transfer'
import type { PlayRequest } from '../core/protocol'
import { session } from './net'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

export interface Player {
  /** Starts a track here, at a position, playing or paused. */
  play(request: PlayRequest, positionMs: number, paused: boolean): Promise<void>
  seek(ms: number): Promise<void>
  pause(): Promise<void>
  resume(): Promise<void>
  /** Where the track playing here is, and whether it runs; null if nothing plays here. */
  here(): { trackUri: string; positionMs: number; playing: boolean } | null
  /** Whether this account is a guest in a Jam right now. */
  guest(): boolean
}

let player: Player | null = null
let log: (message: string, data?: unknown) => void = () => {}

export function configure(to: Player, logger: typeof log): void {
  player = to
  log = logger
}

/** What the host plays, as last heard. */
let host: HostPlayback | null = null
/** Spotify's own player is given this long to follow by itself before the app steps in. */
const GRACE_MS = 2500
/** This far apart counts as out of step. */
const DRIFT_MS = 3000
/** Starting a track asks Spotify for a licence; it is not asked for more often than this. */
const START_GAP_MS = 4000
let lastStart = 0
let check: ReturnType<typeof setTimeout> | undefined

const fromJam = (command: Json): boolean => String(command?.from_device_identifier ?? '').startsWith('social-connect')

/** Takes in a command pushed to this device. Only those from a Jam are followed. */
export function heard(command: Json): void {
  if (!fromJam(command)) return
  const now = Date.now()
  const endpoint: unknown = command.endpoint
  switch (endpoint) {
    case 'transfer':
      // A transfer that names no track comes when the Jam is left or ended; it starts nothing.
      host = typeof command.data === 'string' ? hostPlayback(command.data, now) : null
      break
    case 'pause':
      if (host) host = { ...host, positionMs: hostPosition(host, now), at: now, paused: true }
      break
    case 'resume':
      if (host) host = { ...host, at: now, paused: false }
      break
    case 'seek_to':
      if (host && typeof command.value === 'number') host = { ...host, positionMs: command.value, at: now }
      break
    case 'skip_next':
    case 'skip_prev': {
      // Where a skip leads is only known when it names the track; otherwise the next transfer will say.
      const uri: unknown = command.track?.uri
      host = host && typeof uri === 'string' ? { ...host, trackUri: uri, trackUid: command.track?.uid ?? null, positionMs: 0, at: now, paused: false } : null
      break
    }
    default:
      break
  }
  log('jam: command', { endpoint, track: !!host, paused: host?.paused })
  clearTimeout(check)
  if (host) check = setTimeout(() => void catchUp().catch((err) => log('jam: follow failed', { error: String(err) })), GRACE_MS)
}

/** Makes this device do what the host does, if it does not already. */
async function catchUp(): Promise<void> {
  if (!player || !host || !player.guest()) return
  const now = Date.now()
  const position = hostPosition(host, now)
  const duration = Number(session.cluster?.player_state?.duration ?? session.cluster?.player_state?.track?.metadata?.duration) || 0
  const here = player.here()
  if (here && here.trackUri === host.trackUri) {
    if (host.paused && here.playing) await player.pause()
    else if (!host.paused && !here.playing) await player.resume()
    // Past the end the track is over; the next one comes with the next transfer.
    if (Math.abs(here.positionMs - position) > DRIFT_MS && (!duration || position < duration)) {
      log('jam: seek to host', { driftMs: Math.round(here.positionMs - position) })
      await player.seek(position)
    }
    return
  }
  if (now - lastStart < START_GAP_MS) {
    clearTimeout(check)
    check = setTimeout(() => void catchUp().catch(() => {}), lastStart + START_GAP_MS - now)
    return
  }
  lastStart = now
  log('jam: start host track', { context: host.contextUri?.split(':')[1] ?? null, paused: host.paused, wasHere: !!here })
  await player.play({ contextUri: host.contextUri ?? host.trackUri, trackUri: host.trackUri, trackUid: host.trackUid ?? undefined }, position, host.paused)
}

/** Forgets the host, as when the Jam is left. */
export function forget(): void {
  host = null
  lastStart = 0
  clearTimeout(check)
}
