// A Jam: several people listening to the same queue together, each on their own device or all on one.
// Spotify's interface for it is not documented; what is known of it comes from watching Spotify's own
// apps, and it may change. So nothing here takes a field for granted.

import type { Jam, JamMember } from './protocol'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)

/** A field of an answer, which Spotify writes now in snake_case, now in camelCase. */
const field = (json: Json, snake: string): unknown => json?.[snake] ?? json?.[snake.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())]

/** What stands for a person in a Jam, from an entry of `session_members`. */
function member(entry: Json, ownerId: string | null): JamMember | null {
  const id = text(entry?.id) ?? text(entry?.username)
  if (!id) return null
  const image = text(field(entry, 'image_url')) ?? text(field(entry, 'large_image_url'))
  return {
    id,
    name: text(field(entry, 'display_name')) ?? text(entry?.username) ?? id,
    image: image && image.startsWith('https://') ? image : null,
    host: field(entry, 'is_session_owner') === true || (ownerId !== null && (entry?.id === ownerId || entry?.username === ownerId))
  }
}

/** The link that invites into a Jam, and Spotify's own picture of it that its apps can scan. */
export const jamLink = (token: string): string => 'https://open.spotify.com/socialsession/' + token
export const jamCode = (token: string): string => `https://scannables.scdn.co/uri/plain/png/000000/white/640/spotify%3Asocialsession%3A${encodeURIComponent(token)}`

/**
 * A Jam from what Spotify answers about a session; null if the answer is none, or is of a session
 * that has ended.
 */
export function jamFromJson(json: Json): Jam | null {
  const id = text(field(json, 'session_id'))
  const token = text(field(json, 'join_session_token'))
  if (!id || !token || json?.active === false) return null
  const ownerId = text(field(json, 'session_owner_id'))
  const listed = field(json, 'session_members')
  const members: JamMember[] = (Array.isArray(listed) ? listed : []).map((entry: Json) => member(entry, ownerId)).filter((m: JamMember | null): m is JamMember => m !== null)
  return { id, token, link: jamLink(token), code: jamCode(token), mine: field(json, 'is_session_owner') === true, members }
}

/** A Jam's token is letters, digits, and now and then a dash or an underscore. */
const TOKEN = /^[A-Za-z0-9_-]{6,}$/
const SHORT_HOSTS = ['spotify.link', 'spotify.app.link']

/**
 * What a pasted invitation is: the token of the Jam, if it can be read off it; a short link, which
 * has to be followed first to find out where it leads; or nothing that invites into a Jam.
 */
export function readInvite(pasted: string): { token: string } | { short: string } | null {
  const invite = pasted.trim()
  const uri = /^spotify:socialsession:([^:?\s]+)/.exec(invite)
  if (uri) return TOKEN.test(uri[1]) ? { token: uri[1] } : null
  if (TOKEN.test(invite) && !invite.includes('.')) return { token: invite }
  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(invite) ? invite : 'https://' + invite)
  } catch {
    return null
  }
  if (SHORT_HOSTS.includes(url.hostname)) return url.pathname.length > 1 ? { short: 'https://' + url.hostname + url.pathname } : null
  if (url.hostname !== 'open.spotify.com') return null
  // The address may carry a language in front, as in /intl-de/socialsession/…
  const path = /\/socialsession\/([^/?#]+)/.exec(url.pathname)
  return path && TOKEN.test(path[1]) ? { token: path[1] } : null
}
