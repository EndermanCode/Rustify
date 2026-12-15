import { describe, expect, it } from 'vitest'
import { gidToId, hostPlayback, hostPosition, readFields } from './transfer'

// A small protobuf writer, just enough to build what Spotify sends.
const varint = (n: number): number[] => {
  const out: number[] = []
  while (n >= 0x80) {
    out.push((n % 128) | 0x80)
    n = Math.floor(n / 128)
  }
  out.push(n)
  return out
}
const num = (field: number, n: number): number[] => [...varint(field * 8), ...varint(n)]
const bytes = (field: number, value: number[] | string): number[] => {
  const raw = typeof value === 'string' ? [...new TextEncoder().encode(value)] : value
  return [...varint(field * 8 + 2), ...varint(raw.length), ...raw]
}
const double = (field: number): number[] => [...varint(field * 8 + 1), 0, 0, 0, 0, 0, 0, 0xf0, 0x3f]
const b64 = (raw: number[]): string => btoa(String.fromCharCode(...raw))

const NOW = 1_765_000_000_000

function transfer({ paused = false, uri = 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', withContext = true, stamp = NOW - 2000 } = {}): string {
  const track = [...bytes(1, uri), ...bytes(2, 'uid-1')]
  const playback = [...num(1, stamp), ...num(2, 30_000), ...double(3), ...num(4, paused ? 1 : 0), ...bytes(5, track)]
  const session = [...(withContext ? bytes(2, bytes(1, 'spotify:playlist:37i9dQZF1DXcBWIGoYBM5M')) : []), ...bytes(3, 'uid-ctx')]
  return b64([...bytes(1, [8, 1]), ...bytes(2, playback), ...bytes(3, session), ...num(5, NOW)])
}

describe('readFields', () => {
  it('reads numbers, nested messages and skips fixed-width fields', () => {
    const fields = readFields(Uint8Array.from([...num(1, 300), ...double(2), ...bytes(3, 'hi'), ...num(1, 5)]))
    expect(fields.get(1)).toEqual([300, 5])
    expect(fields.has(2)).toBe(false)
    expect(new TextDecoder().decode(fields.get(3)![0] as Uint8Array)).toBe('hi')
  })

  it('refuses what is cut short', () => {
    expect(() => readFields(Uint8Array.from([0x1a, 5, 1]))).toThrow()
  })
})

describe('hostPlayback', () => {
  it('reads track, list, position and whether it is paused', () => {
    expect(hostPlayback(transfer(), NOW)).toEqual({
      contextUri: 'spotify:playlist:37i9dQZF1DXcBWIGoYBM5M',
      trackUri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC',
      trackUid: 'uid-1',
      positionMs: 30_000,
      at: NOW - 2000,
      paused: false
    })
    expect(hostPlayback(transfer({ paused: true }), NOW)?.paused).toBe(true)
  })

  it('does without a list', () => {
    expect(hostPlayback(transfer({ withContext: false }), NOW)?.contextUri).toBeNull()
  })

  it('takes its own clock when the host clock is far off', () => {
    expect(hostPlayback(transfer({ stamp: 5 }), NOW)?.at).toBe(NOW)
  })

  it('finds nothing to play in a transfer without a track, or in garbage', () => {
    expect(hostPlayback(b64([...bytes(1, [8, 1])]), NOW)).toBeNull()
    expect(hostPlayback('not base64 at all!', NOW)).toBeNull()
    expect(hostPlayback(b64([0x12, 40, 1, 2]), NOW)).toBeNull()
  })

  it('names the track by its id when the uri is missing', () => {
    const gid = [0xb8, 0x61, 0x4b, 0x0b, 0x4a, 0xc0, 0x4f, 0x0d, 0x9a, 0x8a, 0x57, 0x47, 0xbd, 0x67, 0x8e, 0x48]
    const raw = [...bytes(2, [...num(2, 0), ...bytes(5, bytes(3, gid))])]
    expect(hostPlayback(b64(raw), NOW)?.trackUri).toBe('spotify:track:' + gidToId(Uint8Array.from(gid)))
  })
})

describe('gidToId', () => {
  it('turns 16 bytes into the 22 characters of a uri', () => {
    expect(gidToId(new Uint8Array(16))).toBe('0'.repeat(22))
    expect(gidToId(Uint8Array.from([...new Array(15).fill(0), 61]))).toBe('0'.repeat(21) + 'Z')
  })
})

describe('hostPosition', () => {
  const host = { contextUri: null, trackUri: 'spotify:track:x', trackUid: null, positionMs: 1000, at: NOW, paused: false }
  it('runs on while playing and stands while paused', () => {
    expect(hostPosition(host, NOW + 5000)).toBe(6000)
    expect(hostPosition({ ...host, paused: true }, NOW + 5000)).toBe(1000)
  })
})
