import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./net', () => ({ session: { cluster: null } }))
import { configure, forget, heard } from './jamFollow'

const NOW = 1_765_000_000_000
const varint = (n: number): number[] => {
  const out: number[] = []
  while (n >= 0x80) {
    out.push((n % 128) | 0x80)
    n = Math.floor(n / 128)
  }
  return [...out, n]
}
const bytes = (field: number, value: number[] | string): number[] => {
  const raw = typeof value === 'string' ? [...new TextEncoder().encode(value)] : value
  return [...varint(field * 8 + 2), ...varint(raw.length), ...raw]
}
const num = (field: number, n: number): number[] => [...varint(field * 8), ...varint(n)]
const data = (uri: string, positionMs: number, paused = false): string =>
  btoa(String.fromCharCode(...bytes(2, [...num(1, NOW), ...num(2, positionMs), ...num(4, paused ? 1 : 0), ...bytes(5, bytes(1, uri))]), ...bytes(3, bytes(2, bytes(1, 'spotify:album:a')))))

const A = 'spotify:track:aaaaaaaaaaaaaaaaaaaaaa'
const B = 'spotify:track:bbbbbbbbbbbbbbbbbbbbbb'
const JAM = 'social-connect-0123'

describe('playing along in a Jam', () => {
  let here: { trackUri: string; positionMs: number; playing: boolean } | null
  let guest: boolean
  const player = { play: vi.fn(async () => {}), seek: vi.fn(async () => {}), pause: vi.fn(async () => {}), resume: vi.fn(async () => {}), here: () => here, guest: () => guest }

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW })
    here = null
    guest = true
    for (const fn of [player.play, player.seek, player.pause, player.resume]) fn.mockClear()
    configure(player, () => {})
  })
  afterEach(() => {
    forget()
    vi.useRealTimers()
  })

  it('starts the host track at the host position when the page did not', async () => {
    heard({ endpoint: 'transfer', from_device_identifier: JAM, data: data(A, 10_000) })
    await vi.advanceTimersByTimeAsync(2500)
    expect(player.play).toHaveBeenCalledWith({ contextUri: 'spotify:album:a', trackUri: A, trackUid: undefined }, 12_500, false)
  })

  it('leaves it alone when the page followed by itself', async () => {
    here = { trackUri: A, positionMs: 12_400, playing: true }
    heard({ endpoint: 'transfer', from_device_identifier: JAM, data: data(A, 10_000) })
    await vi.advanceTimersByTimeAsync(2500)
    expect(player.play).not.toHaveBeenCalled()
    expect(player.seek).not.toHaveBeenCalled()
  })

  it('seeks when out of step, and pauses with the host', async () => {
    here = { trackUri: A, positionMs: 40_000, playing: true }
    heard({ endpoint: 'transfer', from_device_identifier: JAM, data: data(A, 10_000) })
    await vi.advanceTimersByTimeAsync(2500)
    expect(player.seek).toHaveBeenCalledWith(12_500)
    here = { trackUri: A, positionMs: 13_000, playing: true }
    heard({ endpoint: 'pause', from_device_identifier: JAM })
    await vi.advanceTimersByTimeAsync(2500)
    expect(player.pause).toHaveBeenCalled()
  })

  it('follows a skip that names its track', async () => {
    here = { trackUri: A, positionMs: 12_000, playing: true }
    heard({ endpoint: 'transfer', from_device_identifier: JAM, data: data(A, 10_000) })
    heard({ endpoint: 'skip_next', from_device_identifier: JAM, track: { uri: B } })
    await vi.advanceTimersByTimeAsync(2500)
    expect(player.play).toHaveBeenCalledWith(expect.objectContaining({ trackUri: B }), 2500, false)
  })

  it('ignores commands from anyone but the Jam, transfers without a track, and Jams it hosts', async () => {
    heard({ endpoint: 'transfer', from_device_identifier: 'phone', data: data(A, 0) })
    heard({ endpoint: 'transfer', from_device_identifier: JAM, data: btoa('\x0a\x02\x08\x01') })
    await vi.advanceTimersByTimeAsync(3000)
    guest = false
    heard({ endpoint: 'transfer', from_device_identifier: JAM, data: data(A, 0) })
    await vi.advanceTimersByTimeAsync(3000)
    expect(player.play).not.toHaveBeenCalled()
  })
})
