import { describe, expect, it } from 'vitest'
import { canvasRequest, clipUrlIn, retarget } from './canvas'

describe('canvasRequest', () => {
  it('wraps the uri in two length-prefixed fields', () => {
    const uri = 'spotify:track:4uLU6hMCjMI75M1A2tKUQC'
    const bytes = canvasRequest(uri)
    expect([...bytes.slice(0, 4)]).toEqual([0x0a, uri.length + 2, 0x0a, uri.length])
    expect(new TextDecoder().decode(bytes.slice(4))).toBe(uri)
  })
})

describe('retarget', () => {
  it('replaces the track whatever the variable is called', () => {
    const variables = { trackUri: 'spotify:track:old', locale: 'de' }
    expect(retarget(variables, 'spotify:track:new')).toBe(true)
    expect(variables).toEqual({ trackUri: 'spotify:track:new', locale: 'de' })
  })

  it('reports a request that names no track', () => {
    expect(retarget({ uri: 'spotify:album:x', limit: 5 }, 'spotify:track:new')).toBe(false)
  })
})

describe('clipUrlIn', () => {
  const url = 'https://canvaz.scdn.co/upload/artist/abc/video/0123abcd.cnvs.mp4'

  it('finds the clip in a binary answer', () => {
    expect(clipUrlIn(`\n\x7f\n\x20id\x12\x40${url}\x1a\x10fileid\x20\x01`)).toBe(url)
  })

  it('finds the clip in a GraphQL answer', () => {
    expect(clipUrlIn(JSON.stringify({ trackUnion: { canvas: { type: 'VIDEO_LOOPING', url } } }))).toBe(url)
  })

  it('ignores still pictures and other hosts', () => {
    expect(clipUrlIn('https://canvaz.scdn.co/upload/artist/abc/image/0123.cnvs.jpg')).toBeNull()
    expect(clipUrlIn('https://example.com/clip.mp4')).toBeNull()
    expect(clipUrlIn('')).toBeNull()
  })
})
