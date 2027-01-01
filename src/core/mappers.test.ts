import { describe, expect, it } from 'vitest'
import { albumFromGql, artistFromGql, entityFromGql, imageUrl, libraryFromGql, lyricsFromJson, playlistFromGql, searchFromGql, stateFromCluster, trackFromGql, trackFromMetadata, completeTrack } from './mappers'
import { DJ_URI, formatTime, kindOf, nextRepeat, positionAt, upcoming, type PlayerState } from './protocol'

const sources = [
  { url: 'small', width: 64 },
  { url: 'mid', width: 300 },
  { url: 'big', width: 640 }
]
const gqlTrack = (id: string, extra: object = {}) => ({
  uri: `spotify:track:${id}`,
  name: `Song ${id}`,
  artists: { items: [{ uri: 'spotify:artist:a1', profile: { name: 'One' } }, { profile: { name: 'Two' } }] },
  albumOfTrack: { name: 'Album', uri: 'spotify:album:al1', coverArt: { sources } },
  duration: { totalMilliseconds: 200_000 },
  ...extra
})

describe('trackFromGql', () => {
  it('maps a search track, with a mid-sized cover and a small one for rows', () => {
    expect(trackFromGql(gqlTrack('t1'))).toEqual({
      uri: 'spotify:track:t1',
      uid: undefined,
      name: 'Song t1',
      artists: 'One, Two',
      artistUri: 'spotify:artist:a1',
      artistList: [{ name: 'One', uri: 'spotify:artist:a1' }, { name: 'Two' }],
      album: 'Album',
      albumUri: 'spotify:album:al1',
      cover: 'mid',
      thumb: 'small',
      durationMs: 200_000
    })
  })

  it('names no artists one by one where none of them has a page', () => {
    const t = trackFromGql(gqlTrack('t1', { artists: { items: [{ profile: { name: 'One' } }] } }))!
    expect(t.artists).toBe('One')
    expect('artistList' in t).toBe(false)
  })

  it('offers no small cover where there is only one picture, or none', () => {
    const single = trackFromGql(gqlTrack('t1', { albumOfTrack: { name: 'Album', coverArt: { sources: [{ url: 'only' }] } } }))!
    expect(single.cover).toBe('only')
    expect('thumb' in single).toBe(false)
    expect('thumb' in trackFromGql({ uri: 'spotify:track:t2', name: 'X' }, { cover: 'c' })!).toBe(false)
  })

  it('reads the playlist duration field and falls back to the given album', () => {
    const t = trackFromGql({ uri: 'spotify:track:t2', name: 'X', trackDuration: { totalMilliseconds: 5 } }, { cover: 'c', album: 'A', albumUri: 'u' }, 'uid9')
    expect(t).toMatchObject({ durationMs: 5, cover: 'c', album: 'A', albumUri: 'u', uid: 'uid9', artists: '' })
  })

  it('rejects episodes, missing data and non-tracks', () => {
    expect(trackFromGql({ uri: 'spotify:episode:e1' })).toBeNull()
    expect(trackFromGql(null)).toBeNull()
    expect(trackFromGql({})).toBeNull()
  })
})

describe('entityFromGql', () => {
  it('maps each kind', () => {
    expect(entityFromGql({ data: { uri: 'spotify:artist:a', profile: { name: 'Art' }, visuals: { avatarImage: { sources } } } })).toEqual({ uri: 'spotify:artist:a', kind: 'artist', name: 'Art', subtitle: 'Künstler', image: 'mid', thumb: 'small' })
    expect(entityFromGql({ data: { uri: 'spotify:album:b', name: 'Alb', artists: { items: [{ profile: { name: 'Art' } }] }, coverArt: { sources } } })).toMatchObject({ kind: 'album', subtitle: 'Art' })
    expect(entityFromGql({ data: { uri: 'spotify:playlist:p', name: 'PL', ownerV2: { data: { name: 'Me' } }, images: { items: [{ sources: [{ url: 'only' }] }] } } })).toMatchObject({ kind: 'playlist', subtitle: 'Me', image: 'only' })
    expect(entityFromGql({ data: { uri: 'spotify:collection:tracks', name: 'Liked Songs', count: 12 } })).toMatchObject({ kind: 'collection', subtitle: '12 Songs', image: null })
  })

  it('uses the wrapper uri when the data has none, and skips unknown things', () => {
    expect(entityFromGql({ _uri: 'spotify:artist:z', data: { profile: { name: 'Z' } } })?.uri).toBe('spotify:artist:z')
    expect(entityFromGql({ data: { uri: 'spotify:show:s' } })).toBeNull()
    expect(entityFromGql(undefined)).toBeNull()
  })
})

describe('searchFromGql', () => {
  const top = {
    searchV2: {
      topResultsV2: {
        itemsV2: [
          { item: { data: { uri: 'spotify:artist:a', profile: { name: 'Art' } } } },
          { item: { data: gqlTrack('t1') } },
          { item: { data: { uri: 'spotify:album:b', name: 'Alb' } } },
          { item: { data: { uri: 'spotify:playlist:p', name: 'PL' } } },
          { item: { data: { uri: 'spotify:show:s' } } },
          { item: null }
        ]
      }
    }
  }
  const tracks = { searchV2: { tracksV2: { items: [{ item: { data: gqlTrack('t1') } }, { item: { data: gqlTrack('t2') } }] } } }

  it('groups mixed hits and merges the track tab without duplicates', () => {
    const r = searchFromGql(top, tracks)
    expect(r.tracks.map((t) => t.uri)).toEqual(['spotify:track:t1', 'spotify:track:t2'])
    expect([r.artists.length, r.albums.length, r.playlists.length]).toEqual([1, 1, 1])
  })

  it('survives missing answers', () => {
    expect(searchFromGql(null, null)).toEqual({ tracks: [], artists: [], albums: [], playlists: [] })
    expect(searchFromGql(top, null).tracks).toHaveLength(1)
  })
})

describe('lists', () => {
  it('maps the library and drops unknown entries', () => {
    const data = { me: { libraryV3: { items: [{ item: { data: { uri: 'spotify:playlist:p', name: 'PL' } } }, { item: { data: { uri: 'spotify:show:s' } } }, { item: { __typename: 'NotFound', _uri: 'spotify:playlist:gone' } }, {}] } } }
    expect(libraryFromGql(data).map((e) => e.uri)).toEqual(['spotify:playlist:p'])
    expect(libraryFromGql(undefined)).toEqual([])
  })

  it('maps a playlist with uids and total', () => {
    const data = { playlistV2: { uri: 'spotify:playlist:p', name: 'PL', ownerV2: { data: { name: 'Me' } }, content: { totalCount: 40, items: [{ uid: 'u1', itemV2: { data: gqlTrack('t1') } }, { uid: 'u2', itemV2: { data: { uri: 'spotify:episode:e' } } }] } } }
    const list = playlistFromGql(data, 'spotify:playlist:p')
    expect(list).toMatchObject({ contextUri: 'spotify:playlist:p', kind: 'playlist', name: 'PL', subtitle: 'Me', total: 40 })
    expect(list.tracks).toHaveLength(1)
    expect(list.tracks[0].uid).toBe('u1')
  })

  it('names the liked songs when Spotify sends no name', () => {
    expect(playlistFromGql({ playlistV2: { content: { items: [] } } }, 'spotify:collection:tracks')).toMatchObject({ kind: 'collection', name: 'Lieblingssongs', total: 0 })
  })

  it('gives album tracks the album cover and name', () => {
    const data = { albumUnion: { uri: 'spotify:album:b', name: 'Alb', date: { isoString: '2001-03-12T00:00:00Z' }, artists: { items: [{ profile: { name: 'Art' } }] }, coverArt: { sources }, tracksV2: { totalCount: 1, items: [{ uid: 'x', track: { uri: 'spotify:track:t', name: 'S', artists: { items: [] }, duration: { totalMilliseconds: 9 } } }] } } }
    const album = albumFromGql(data)
    expect(album).toMatchObject({ subtitle: 'Art · 2001', image: 'mid', total: 1 })
    expect(album.tracks[0]).toMatchObject({ cover: 'mid', album: 'Alb', albumUri: 'spotify:album:b', uid: 'x' })
  })

  it('collects an artist page and removes duplicate releases', () => {
    const release = { uri: 'spotify:album:b', name: 'Alb', date: { year: 2001 }, coverArt: { sources } }
    const data = { artistUnion: { uri: 'spotify:artist:a', profile: { name: 'Art' }, discography: { topTracks: { items: [{ track: gqlTrack('t1') }] }, popularReleasesAlbums: { items: [release] }, albums: { items: [{ releases: { items: [release, { uri: 'spotify:album:c', name: 'C' }] } }] } } } }
    const page = artistFromGql(data)
    expect(page.topTracks).toHaveLength(1)
    expect(page.albums.map((a) => [a.uri, a.subtitle])).toEqual([['spotify:album:b', '2001'], ['spotify:album:c', 'Album']])
    expect(artistFromGql(null)).toMatchObject({ name: '', topTracks: [], albums: [] })
  })
})

describe('lyricsFromJson', () => {
  it('maps synced lines and turns the note sign into a gap', () => {
    expect(lyricsFromJson({ lyrics: { syncType: 'LINE_SYNCED', lines: [{ startTimeMs: '1200', words: 'Hi' }, { startTimeMs: '5000', words: '♪' }] } })).toEqual({ synced: true, lines: [{ t: 1200, text: 'Hi' }, { t: 5000, text: '' }] })
  })

  it('flags unsynced lyrics and handles absence', () => {
    expect(lyricsFromJson({ lyrics: { syncType: 'UNSYNCED', lines: [{ startTimeMs: '0', words: 'a' }] } })?.synced).toBe(false)
    expect(lyricsFromJson({ lyrics: { lines: [] } })).toBeNull()
    expect(lyricsFromJson(null)).toBeNull()
  })
})

describe('editable playlists', () => {
  it('reads whether the user may change a playlist, and leaves it open when Spotify does not say', () => {
    const playlist = (capabilities?: object) => ({ data: { uri: 'spotify:playlist:p', name: 'P', currentUserCapabilities: capabilities } })
    expect(entityFromGql(playlist({ canEditItems: true }))?.editable).toBe(true)
    expect(entityFromGql(playlist({ canEditItems: false }))?.editable).toBe(false)
    expect(entityFromGql(playlist())?.editable).toBeUndefined()
    expect(playlistFromGql({ playlistV2: { currentUserCapabilities: { canEditItems: false } } }, 'spotify:playlist:p').editable).toBe(false)
  })
})

describe('trackFromMetadata', () => {
  const gid = '0'.repeat(31) + '1'
  const json = { name: 'Song', duration: 200000, artist: [{ gid, name: 'A' }, { name: 'B' }], album: { gid, name: 'Alb', cover_group: { image: [{ file_id: 'small', width: 64 }, { file_id: 'big', width: 640 }, { width: 300 }] } } }

  it('maps name, artists, album, the largest cover and a small one', () => {
    expect(trackFromMetadata(json, 'spotify:track:x')).toEqual({ uri: 'spotify:track:x', name: 'Song', artists: 'A, B', artistUri: 'spotify:artist:0000000000000000000001', album: 'Alb', albumUri: 'spotify:album:0000000000000000000001', cover: 'https://i.scdn.co/image/big', thumb: 'https://i.scdn.co/image/small', durationMs: 200000 })
  })

  it('copes with missing parts and rejects an answer without a name', () => {
    expect(trackFromMetadata({ name: 'Solo' }, 'u')).toEqual({ uri: 'u', name: 'Solo', artists: '', artistUri: undefined, album: '', albumUri: undefined, cover: null, durationMs: 0 })
    expect(trackFromMetadata({}, 'u')).toBeNull()
    expect(trackFromMetadata(null, 'u')).toBeNull()
  })

  it('completes a bare track without overwriting what is known', () => {
    const details = trackFromMetadata(json, 'spotify:track:x')!
    const bare = { uri: 'spotify:track:x', uid: 'u1', name: '', artists: '', album: '', cover: null, durationMs: 218_000 }
    expect(completeTrack(bare, details)).toMatchObject({ uid: 'u1', name: 'Song', artists: 'A, B', cover: 'https://i.scdn.co/image/big', durationMs: 218_000 })
    expect(completeTrack(bare, details).thumb).toBe('https://i.scdn.co/image/small')
    expect(completeTrack({ ...bare, name: 'Own' }, details).name).toBe('Own')
    expect(completeTrack(bare, undefined)).toBe(bare)
  })
})

describe('stateFromCluster', () => {
  const entry = (id: string) => ({ uri: `spotify:track:${id}`, uid: 'u' + id, metadata: { title: 'T' + id, artist_name: 'Art', album_title: 'Alb', image_large_url: 'spotify:image:abc', duration: '180000' } })
  const cluster = (over: object = {}, ps: object = {}) => ({
    active_device_id: 'me',
    server_timestamp_ms: '11000',
    devices: { me: { name: 'Web Player', volume: 32767 }, other: { name: 'Handy', volume: 65535 } },
    player_state: {
      timestamp: '10000',
      position_as_of_timestamp: '30000',
      is_playing: true,
      is_paused: false,
      context_uri: 'spotify:album:b',
      options: { shuffling_context: true, repeating_context: true, repeating_track: false },
      track: entry('1'),
      next_tracks: [entry('2'), { uri: 'spotify:delimiter' }, entry('3')],
      ...ps
    },
    ...over
  })

  it('maps track, options, queue and volume', () => {
    const s = stateFromCluster(cluster(), 'me', 5)
    expect(s.track).toMatchObject({ uri: 'spotify:track:1', name: 'T1', cover: 'https://i.scdn.co/image/abc', durationMs: 180_000 })
    expect(s).toMatchObject({ isPlaying: true, shuffle: true, repeat: 'context', contextUri: 'spotify:album:b', activeHere: true, activeDevice: 'Web Player', at: 5 })
    expect(s.volume).toBeCloseTo(0.5, 2)
    expect(s.queue.map((t) => t.uri)).toEqual(['spotify:track:2', 'spotify:track:3'])
  })

  it('offers the small cover for rows where the state carries one', () => {
    const withSmall = { ...entry('1'), metadata: { ...entry('1').metadata, image_small_url: 'spotify:image:tiny' } }
    const s = stateFromCluster(cluster({}, { track: withSmall }), 'me', 5)
    expect(s.track).toMatchObject({ cover: 'https://i.scdn.co/image/abc', thumb: 'https://i.scdn.co/image/tiny' })
    // Without one, or with nothing but the small one, there is no second picture to offer.
    expect('thumb' in s.queue[0]).toBe(false)
    const onlySmall = { ...entry('1'), metadata: { title: 'T', image_small_url: 'spotify:image:tiny' } }
    const t = stateFromCluster(cluster({}, { track: onlySmall }), 'me', 5).track!
    expect(t.cover).toBe('https://i.scdn.co/image/tiny')
    expect('thumb' in t).toBe(false)
  })

  it('keeps what tells one queue entry from another: its place in the list and where it comes from', () => {
    const next = [{ ...entry('2'), provider: 'queue' }, { ...entry('3'), provider: 'context' }, entry('4')]
    const { queue } = stateFromCluster(cluster({}, { next_tracks: next }), 'me', 0)
    expect(queue.map(({ uid, provider, queued }) => ({ uid, provider, queued }))).toEqual([
      { uid: 'u2', provider: 'queue', queued: true },
      { uid: 'u3', provider: 'context', queued: undefined },
      { uid: 'u4', provider: undefined, queued: undefined }
    ])
  })

  it('advances the position by the age of the state while playing, not while paused', () => {
    expect(stateFromCluster(cluster(), 'me', 0).positionMs).toBe(31_000)
    // Heard four seconds ago: nothing new since means that it plays on, not that it stands still.
    expect(stateFromCluster(cluster(), 'me', 9000, 5000).positionMs).toBe(35_000)
    expect(stateFromCluster(cluster({}, { is_paused: true }), 'me', 9000, 5000).positionMs).toBe(30_000)
    const paused = stateFromCluster(cluster({}, { is_paused: true }), 'me', 0)
    expect(paused).toMatchObject({ isPlaying: false, positionMs: 30_000 })
  })

  it('knows when another device is playing, and repeat-one wins over repeat-all', () => {
    const s = stateFromCluster(cluster({ active_device_id: 'other' }, { options: { repeating_context: true, repeating_track: true } }), 'me', 0)
    expect(s).toMatchObject({ activeHere: false, activeDevice: 'Handy', repeat: 'track', volume: 1 })
  })

  it('lists the devices that can play, this app first', () => {
    const s = stateFromCluster(cluster({ devices: { other: { name: 'Handy', device_type: 'SMARTPHONE' }, me: { name: 'Web Player', device_type: 'COMPUTER' }, tv: { name: 'TV', can_play: false } } }), 'me', 0)
    expect(s.devices).toEqual([
      { id: 'me', name: 'Web Player', kind: 'computer', active: true, here: true },
      { id: 'other', name: 'Handy', kind: 'phone', active: false, here: false }
    ])
  })

  it('notices the DJ talking, whether as an entry that is no track or as a marked track', () => {
    const talk = stateFromCluster(cluster({}, { context_uri: DJ_URI, duration: '9000', track: { uri: 'spotify:episode:x', metadata: {} } }), 'me', 0)
    expect(talk).toMatchObject({ djSpeaking: true, track: { uri: 'spotify:episode:x', name: 'DJ Ben', durationMs: 9000 } })
    const marked = stateFromCluster(cluster({}, { context_uri: DJ_URI, track: { ...entry('1'), metadata: { title: 'T1', 'narration.intro': 'yes' } } }), 'me', 0)
    expect(marked).toMatchObject({ djSpeaking: true, track: { name: 'T1' } })
    expect(stateFromCluster(cluster({}, { context_uri: DJ_URI }), 'me', 0).djSpeaking).toBe(false)
    // Outside the DJ an entry that is no track stays what it was: nothing to show.
    expect(stateFromCluster(cluster({}, { track: { uri: 'spotify:episode:x' } }), 'me', 0)).toMatchObject({ djSpeaking: false, track: null })
  })

  it('keeps the DJ\'s picks out of the queue but shows what the user queued', () => {
    const next_tracks = [entry('2'), { ...entry('3'), provider: 'queue' }]
    expect(upcoming(stateFromCluster(cluster({}, { context_uri: DJ_URI, next_tracks }), 'me', 0)).map((t) => t.uri)).toEqual(['spotify:track:3'])
    expect(upcoming(stateFromCluster(cluster({}, { next_tracks }), 'me', 0))).toHaveLength(2)
  })

  it('copes with an empty cluster', () => {
    // The app was closed mid-track: the state still says "playing", on a device that no longer exists.
    for (const gone of [{ active_device_id: 'old' }, { active_device_id: '' }]) {
      expect(stateFromCluster(cluster(gone), 'me', 0)).toMatchObject({ isPlaying: false, positionMs: 30_000, activeHere: false })
      // No device plays, so the volume is this app's own: the slider stays.
      expect(stateFromCluster(cluster(gone), 'me', 0).volume).toBeCloseTo(0.5, 2)
    }
    expect(stateFromCluster({ player_state: {} }, null, 0)).toMatchObject({ track: null, isPlaying: false, positionMs: 0, queue: [], volume: null, activeHere: false, devices: [] })
  })
})

describe('protocol helpers', () => {
  const state = (over: Partial<PlayerState> = {}): PlayerState => ({ track: { uri: 'u', name: '', artists: '', album: '', cover: null, durationMs: 200_000 }, isPlaying: true, positionMs: 50_000, at: 1000, shuffle: false, repeat: 'off', volume: null, queue: [], contextUri: null, djSpeaking: false, activeHere: true, activeDevice: null, devices: [], ...over })

  it('extrapolates the position and clamps it to the track', () => {
    expect(positionAt(state(), 3500)).toBe(52_500)
    expect(positionAt(state({ isPlaying: false }), 9000)).toBe(50_000)
    expect(positionAt(state({ positionMs: 199_000 }), 60_000)).toBe(200_000)
    expect(positionAt(state({ track: null }), 5000)).toBe(0)
  })

  it('formats, cycles and classifies', () => {
    expect([formatTime(0), formatTime(61_900), formatTime(600_000)]).toEqual(['0:00', '1:01', '10:00'])
    expect([nextRepeat('off'), nextRepeat('context'), nextRepeat('track')]).toEqual(['context', 'track', 'off'])
    expect([kindOf('spotify:album:x'), kindOf('spotify:collection:tracks'), kindOf('spotify:user:me:collection'), kindOf('spotify:show:s')]).toEqual(['album', 'collection', 'collection', null])
    expect([imageUrl('spotify:image:ab'), imageUrl('https://x/y'), imageUrl(''), imageUrl(undefined)]).toEqual(['https://i.scdn.co/image/ab', 'https://x/y', null, null])
  })
})
