// Jams, through the interface Spotify's own apps use for them. Spotify's web player has no Jams, so
// nothing here can be learnt by watching the page: the addresses are the ones its desktop app is known
// to use. They are not documented and were never tried against Spotify from this code's side before it
// shipped; every answer that is not understood is written to the log by its shape (names of fields and
// the status, nothing personal), so that a change at Spotify can be seen for what it is.

import { jamFromJson } from '../core/jam'
import type { Jam } from '../core/protocol'
import { pageFetch, session, sessionReady } from './net'

const BASE = 'https://spclient.wg.spotify.com/social-connect'

let log: (message: string, data?: unknown) => void = () => {}
export function configure(logger: typeof log): void {
  log = logger
}

/** The Jam as last heard of; leaving needs to know which it is and whose. */
let current: Jam | null = null

class Refused extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

/** Spotify delivers a Jam to the device whose push connection is named; it is there a moment after the device. */
async function connectionReady(): Promise<string | null> {
  for (let waited = 0; !session.connectionId && waited < 5000; waited += 100) await new Promise((r) => setTimeout(r, 100))
  return session.connectionId
}

async function ask(what: string, method: 'GET' | 'POST' | 'DELETE', path: string, query: Record<string, string> = {}): Promise<unknown> {
  if (!(await sessionReady('player')) || !session.spHeaders || !session.deviceId) throw new Error('Player noch nicht bereit')
  const connection = await connectionReady()
  if (!connection) log('jam: no push connection', { what })
  const url = `${BASE}${path}?${new URLSearchParams({ ...query, local_device_id: session.deviceId })}`
  const res = await pageFetch(url, {
    method,
    headers: { ...session.spHeaders, accept: 'application/json', ...(connection ? { 'spotify-connection-id': connection } : {}) },
    // Spotify refuses a POST without a length.
    ...(method === 'POST' ? { body: '' } : {}),
    signal: AbortSignal.timeout(10_000)
  })
  const body: unknown = await res.json().catch(() => null)
  if (!res.ok) {
    const said = (body as { message?: unknown } | null)?.message
    log('jam: refused', { what, status: res.status, error: (body as { error_type?: unknown } | null)?.error_type })
    throw new Refused(res.status, typeof said === 'string' && said ? said : `Spotify hat das abgelehnt (${res.status}).`)
  }
  return body
}

/** Takes an answer for the Jam it describes; says so in the log if it describes none where one was expected. */
function taken(what: string, answer: unknown, expected: boolean): Jam | null {
  current = jamFromJson(answer)
  if (!current && expected) log('jam: answer not understood', { what, fields: answer && typeof answer === 'object' ? Object.keys(answer) : typeof answer })
  return current
}

/** The Jam this account is in right now, if any. */
export async function jam(): Promise<Jam | null> {
  try {
    return taken('current', await ask('current', 'GET', '/v2/sessions/current'), false)
  } catch (err) {
    // No Jam is answered with "not found".
    if (err instanceof Refused && err.status === 404) return (current = null)
    throw err
  }
}

/** Starts a Jam, or gives the one already running. */
export async function jamStart(): Promise<Jam> {
  // Without `activate` the Jam does not show on the other members' devices.
  const started = taken('start', await ask('start', 'GET', '/v2/sessions/current_or_new', { activate: 'true', type: 'REMOTE' }), true)
  if (!started) throw new Error('Spotify hat keinen Jam gestartet.')
  return started
}

/** Joins the Jam a token invites to. */
export async function jamJoin(token: string): Promise<Jam> {
  const joined = taken('join', await ask('join', 'POST', `/v2/sessions/join/${encodeURIComponent(token)}`, { join_type: 'deeplinking', playback_control: 'listen_and_control' }), true)
  if (!joined) throw new Error('Spotify hat dich nicht in den Jam gelassen.')
  return joined
}

/** Ends the Jam if it is this account's own, and leaves it otherwise. */
export async function jamLeave(): Promise<void> {
  const leaving = current ?? (await jam())
  if (!leaving) return
  if (leaving.mine) await ask('end', 'DELETE', `/v3/sessions/${encodeURIComponent(leaving.id)}`)
  else {
    try {
      await ask('leave', 'POST', `/v3/sessions/${encodeURIComponent(leaving.id)}/leave`)
    } catch (err) {
      // Spotify's apps have been seen leaving by either address.
      if (!(err instanceof Refused) || ![404, 405].includes(err.status)) throw err
      await ask('leave', 'POST', '/v2/sessions/leave')
    }
  }
  current = null
}

/** Whether this account is a guest in someone else's Jam, whose music it is to play along with. */
export const guest = (): boolean => current !== null && !current.mine

/** What makes a Jam end for this account, of what Spotify pushes about it. */
const GONE = new Set(['SESSION_DELETED', 'YOU_LEFT', 'YOU_WERE_KICKED'])

/** Takes in what Spotify pushes when something about the Jam changes: people coming and going, its end. */
export function heard(update: unknown): void {
  const { reason, session: described } = (update ?? {}) as { reason?: unknown; session?: unknown }
  log('jam: update', { reason })
  if (typeof reason === 'string' && GONE.has(reason)) current = null
  else if (described) current = jamFromJson(described) ?? current
}
