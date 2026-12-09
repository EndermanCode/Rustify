// What a Jam's host is playing, as Spotify hands it to the other members' devices. The host's playback
// does not reach them as a shared state: it arrives as a Connect "transfer" from a virtual device named
// `social-connect-…`, whose `data` is a `TransferState` in protobuf wire format (base64). Only the few
// fields needed to play along are read:
//
//   TransferState { Playback playback = 2; Session current_session = 3; }
//   Playback      { int64 timestamp = 1; int32 position_as_of_timestamp = 2; bool is_paused = 4; ContextTrack current_track = 5; }
//   ContextTrack  { string uri = 1; string uid = 2; bytes gid = 3; }
//   Session       { Context context = 2; string current_uid = 3; }
//   Context       { string uri = 1; }

/** What should be playing, according to the host. */
export interface HostPlayback {
  /** The list the track is played from; null if Spotify did not say. */
  contextUri: string | null
  trackUri: string
  trackUid: string | null
  /** Where the track was at `at`. */
  positionMs: number
  /** When that was, by this machine's clock. */
  at: number
  paused: boolean
}

type Field = number | Uint8Array

/** The fields of one protobuf message, by number; a field given more than once keeps all its values. */
export function readFields(bytes: Uint8Array): Map<number, Field[]> {
  const out = new Map<number, Field[]>()
  let at = 0
  const varint = (): number => {
    let value = 0
    let scale = 1
    for (let i = 0; i < 10; i++) {
      if (at >= bytes.length) throw new Error('truncated')
      const byte = bytes[at++]
      value += (byte & 0x7f) * scale
      scale *= 128
      if (byte < 0x80) return value
    }
    throw new Error('varint too long')
  }
  while (at < bytes.length) {
    const key = varint()
    const field = Math.floor(key / 8)
    let value: Field
    switch (key & 7) {
      case 0:
        value = varint()
        break
      case 1:
        at += 8
        continue
      case 2: {
        const length = varint()
        if (at + length > bytes.length) throw new Error('truncated')
        value = bytes.subarray(at, at + length)
        at += length
        break
      }
      case 5:
        at += 4
        continue
      default:
        throw new Error('unknown wire type')
    }
    const list = out.get(field)
    if (list) list.push(value)
    else out.set(field, [value])
  }
  return out
}

const bytesOf = (fields: Map<number, Field[]>, n: number): Uint8Array | null => {
  const value = fields.get(n)?.[0]
  return value instanceof Uint8Array ? value : null
}
const numberOf = (fields: Map<number, Field[]>, n: number): number | null => {
  const value = fields.get(n)?.[0]
  return typeof value === 'number' ? value : null
}
const textOf = (fields: Map<number, Field[]>, n: number): string | null => {
  const value = bytesOf(fields, n)
  const text = value ? new TextDecoder().decode(value) : ''
  return text || null
}
const messageOf = (fields: Map<number, Field[]>, n: number): Map<number, Field[]> => {
  const value = bytesOf(fields, n)
  return value ? readFields(value) : new Map()
}

const BASE62 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'

/** A track's 16-byte id as the 22 characters of its uri. */
export function gidToId(gid: Uint8Array): string {
  let n = 0n
  for (const byte of gid) n = n * 256n + BigInt(byte)
  let id = ''
  for (let i = 0; i < 22; i++) {
    id = BASE62[Number(n % 62n)] + id
    n /= 62n
  }
  return id
}

function base64Bytes(text: string): Uint8Array {
  const plain = atob(text.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(plain, (c) => c.charCodeAt(0))
}

/** A timestamp from the host's clock is believed if it is within a day of this one's. */
const DAY_MS = 86_400_000

/**
 * What the host plays, from the `data` of a Jam's transfer. Null if it names no track, as when the
 * Jam is left or ended: such a transfer must not start anything.
 * @param now this machine's clock when the transfer arrived
 */
export function hostPlayback(data: string | Uint8Array, now: number): HostPlayback | null {
  let state: Map<number, Field[]>
  try {
    state = readFields(typeof data === 'string' ? base64Bytes(data) : data)
  } catch {
    return null
  }
  try {
    const playback = messageOf(state, 2)
    const track = messageOf(playback, 5)
    const session = messageOf(state, 3)
    const context = messageOf(session, 2)
    const gid = bytesOf(track, 3)
    const trackUri = textOf(track, 1) ?? (gid?.length === 16 ? 'spotify:track:' + gidToId(gid) : null)
    if (!trackUri || !trackUri.startsWith('spotify:')) return null
    const stamp = numberOf(playback, 1)
    return {
      contextUri: textOf(context, 1),
      trackUri,
      trackUid: textOf(track, 2) ?? textOf(session, 3),
      positionMs: Math.max(0, numberOf(playback, 2) ?? 0),
      at: stamp !== null && Math.abs(stamp - now) < DAY_MS ? stamp : now,
      paused: numberOf(playback, 4) === 1
    }
  } catch {
    return null
  }
}

/** Where the host's track is at `now`. */
export const hostPosition = (host: HostPlayback, now: number): number => (host.paused ? host.positionMs : host.positionMs + Math.max(0, now - host.at))
