import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const sent = vi.hoisted(() => ({ bodies: [] as string[], refuse: false }))
vi.mock('./net', () => ({
  session: { cluster: null, deviceId: 'here', spclient: 'https://x.spotify.com', spHeaders: {}, gqlHeaders: null, templates: {}, mediaElements: new Set(), actionHandlers: {} },
  sessionReady: async () => true,
  pageFetch: async (_url: string, init: { body: string }) => {
    sent.bodies.push(init.body)
    return { ok: !sent.refuse, status: sent.refuse ? 503 : 200 }
  },
  songElement: () => null,
  forgetStored: () => {},
  nextAnswer: () => new Promise(() => {})
}))
import { api } from './api'

describe('starting something', () => {
  // One clock for all of them: the module remembers when it last started something.
  beforeAll(() => void vi.useFakeTimers())
  afterAll(() => void vi.useRealTimers())
  beforeEach(() => {
    sent.bodies = []
    sent.refuse = false
  })
  afterEach(() => vi.advanceTimersByTimeAsync(5000))

  it('takes a double click for one', async () => {
    const request = { contextUri: 'spotify:album:a' }
    const first = api.play(request)
    await vi.advanceTimersByTimeAsync(100)
    await first
    await api.play(request)
    await vi.advanceTimersByTimeAsync(2000)
    expect(sent.bodies).toHaveLength(1)
  })

  it('tries again when asked again after Spotify refused', async () => {
    const request = { contextUri: 'spotify:album:b' }
    sent.refuse = true
    const refused = expect(api.play(request)).rejects.toThrow('503')
    await vi.advanceTimersByTimeAsync(100)
    await refused
    sent.refuse = false
    // Well within the time in which a second click counts as part of a double click.
    const again = api.play(request)
    await vi.advanceTimersByTimeAsync(2000)
    await again
    expect(sent.bodies).toHaveLength(2)
  })
})
