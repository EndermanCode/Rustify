// Stand-in engine with made-up data, used when the UI runs in a plain browser (design work, screenshots).

import { jamCode, jamLink } from '../core/jam'
import { rearranged } from '../core/queue'
import { DJ_URI, type ArtistPage, type EngineApi, type EngineStatus, type Entity, type Jam, type PlayerState, type Track, type TrackList } from '../core/protocol'
import type { Engine } from './engine'

const PALETTE = [
  ['#ff4fa3', '#5b2bd9'],
  ['#22c1c3', '#fdbb2d'],
  ['#f12711', '#f5af19'],
  ['#8e2de2', '#4a00e0'],
  ['#11998e', '#38ef7d'],
  ['#fc466b', '#3f5efb']
]
const cover = (i: number): string => {
  const [a, b] = PALETTE[i % PALETTE.length]
  return (
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="640" height="640" fill="url(#g)"/><circle cx="430" cy="230" r="150" fill="#fff" opacity=".25"/></svg>`
    )
  )
}

const TITLES: [string, string][] = [
  ['Midnight Boulevard', 'Nova Lane'],
  ['Paper Planes Over Tokyo', 'The Quiet Hours'],
  ['Glasshouse', 'Aria Mono'],
  ['A Very Long Song Title That Should Be Truncated Somewhere', 'An Equally Long Artist Name Feat. Somebody Else'],
  ['Low Tide', 'Coastline'],
  ['Neon Rain', 'Violet Hour'],
  ['Orbit', 'Satellites'],
  ['Slow Burn', 'Ember'],
  ['Daylight', 'Morrow'],
  ['Static Bloom', 'Nova Lane']
]
const tracks: Track[] = TITLES.map(([name, artists], i) => ({
  uri: `spotify:track:mock${i}`,
  uid: `uid${i}`,
  name,
  artists,
  artistUri: `spotify:artist:mock${i % 5}`,
  // Every other track has a second artist, the way a feature does.
  ...(i % 2 === 1 ? { artistList: [{ name: artists, uri: `spotify:artist:mock${i % 5}` }, { name: 'Mara', uri: 'spotify:artist:mock9' }] } : {}),
  album: `Album ${i + 1}`,
  albumUri: `spotify:album:mock${i % 4}`,
  cover: cover(i),
  durationMs: 180_000 + i * 9000
}))

const entity = (kind: Entity['kind'], i: number, name: string, subtitle: string): Entity => ({ uri: `spotify:${kind}:mock${i}`, kind, name, subtitle, image: cover(i + 2) })
const PARAMS = new URLSearchParams(location.search)
/** `?many` fills the library, for looking at long menus; `?many=1500` says with how much. */
const MANY = PARAMS.has('many') ? Number(PARAMS.get('many')) || 40 : 0
/** `?tracks=1000` makes every list that long, for seeing how a long one holds up. */
const LIST_TOTAL = Number(PARAMS.get('tracks')) || 40
const library: Entity[] = [
  { uri: 'spotify:collection:tracks', kind: 'collection', name: 'Lieblingssongs', subtitle: '412 Songs', image: cover(3) },
  { uri: DJ_URI, kind: 'playlist', name: 'DJ', subtitle: 'Spotify', image: cover(5), editable: false },
  entity('playlist', 0, 'Late Night Drive', 'Du'),
  entity('playlist', 1, 'Fokus', 'Du'),
  entity('playlist', 2, 'Sommer 2026', 'Mara'),
  entity('album', 0, 'Album 1', 'Nova Lane'),
  entity('artist', 1, 'The Quiet Hours', 'Künstler'),
  entity('playlist', 3, 'Eine Playlist mit einem wirklich sehr langen Namen', 'Du'),
  ...Array.from({ length: MANY }, (_, i) => entity('playlist', 10 + i, `Mix ${i + 1}`, 'Du'))
]

/** How many entries of a list one stretch stands for; all but two of them are tracks that can be shown. */
const STRETCH = PARAMS.has('tracks') ? 100 : 12

const list = (uri: string, kind: TrackList['kind'], name: string, subtitle: string): TrackList => ({
  uri,
  contextUri: uri,
  kind,
  name,
  subtitle,
  image: cover(1),
  tracks,
  total: LIST_TOTAL,
  // Two entries of every stretch are ones that cannot be shown, as podcast episodes in a playlist are.
  covered: STRETCH
})

const LINES = ['Streetlights hum a quiet tune', 'I count the shadows on the wall', 'Every window holds a different moon', '', 'And we keep driving through it all', 'Midnight boulevard, take me home', 'Where the neon never sleeps alone', 'Hold the wheel and let it go', 'Somewhere past the radio', 'Midnight boulevard']

export function createMockEngine(): Engine {
  const params = new URLSearchParams(location.search)
  let state: PlayerState = {
    track: params.has('idle') ? null : params.get('dj') === 'talk' ? { uri: 'spotify:episode:mockdj', name: 'DJ Ben', artists: 'Dein DJ von Spotify', album: '', cover: null, durationMs: 14_000 } : tracks[Number(params.get('track') ?? 0)],
    isPlaying: !params.has('idle'),
    positionMs: 41_000,
    at: Date.now(),
    shuffle: true,
    repeat: 'track',
    volume: 0.64,
    queue: tracks.slice(1).map((t) => ({ ...t, provider: 'context' })),
    // `?dj` shows the DJ playing, `?dj=talk` the DJ talking between two songs.
    contextUri: params.has('dj') ? DJ_URI : 'spotify:playlist:mock0',
    djSpeaking: params.get('dj') === 'talk',
    activeHere: !params.has('elsewhere'),
    activeDevice: params.has('elsewhere') ? 'Handy' : 'Web Player',
    devices: [
      { id: 'here', name: 'Rustify', kind: 'computer', active: !params.has('elsewhere'), here: true },
      { id: 'phone', name: 'Handy', kind: 'phone', active: params.has('elsewhere'), here: false },
      { id: 'speaker', name: 'Wohnzimmer', kind: 'speaker', active: false, here: false }
    ]
  }
  // `?native` stands for Rustify's own engine, whose login is in the browser; without it, for Spotify's
  // web player. `?waiting` never gets to know whether anyone is logged in. `?problem=…` says why there
  // is no connection, or why the login failed.
  const problem = params.has('problem') ? params.get('problem') || 'Keine Verbindung zu Spotify. Ich versuche es weiter.' : undefined
  // `?sound=login` stands for an account whose music only Spotify's own player gets, and which is not
  // logged in there yet; with `?sound=later` that comes out while the app runs.
  const sound = (['starting', 'login', 'ready', 'failed'] as const).find((name) => name === params.get('sound'))
  let status: EngineStatus = { loggedIn: params.has('waiting') ? null : !params.has('login'), ready: !problem && !params.has('waiting'), blocked: params.has('blocked'), native: params.has('native'), ...(sound ? { sound } : {}), ...(problem ? { problem } : {}) }
  const statusHandlers = new Set<(s: EngineStatus) => void>()
  const setStatus = (patch: Partial<EngineStatus>): void => {
    status = { ...status, ...patch }
    statusHandlers.forEach((h) => h(status))
  }
  if (params.get('sound') === 'later') {
    setTimeout(() => setStatus({ sound: 'starting' }), 1000)
    setTimeout(() => setStatus({ sound: 'ready' }), 2500)
  }
  const stateHandlers = new Set<(s: PlayerState) => void>()
  // The real engine's state crosses from one window to the other, so every announcement is made of
  // new objects all the way down. A copy does the same here; handing out the same objects would make
  // the UI look better at telling what changed than it is.
  const announce = (): void => stateHandlers.forEach((h) => h(structuredClone(state)))
  const set = (patch: Partial<PlayerState>): void => {
    const now = Date.now()
    const positionMs = state.isPlaying ? state.positionMs + (now - state.at) : state.positionMs
    state = { ...state, positionMs, at: now, ...patch }
    announce()
  }
  // Like the real engine: once a second while something plays, changed or not.
  setInterval(() => state.isPlaying && set({}), 1000)
  // `?jam` starts in a Jam of one's own, `?jam=guest` in somebody else's. Others join one by one.
  let jam: { id: string; token: string; mine: boolean; since: number } | null = params.has('jam') ? { id: 'mockjam', token: 'M0ckJamT0ken', mine: params.get('jam') !== 'guest', since: Date.now() - 60_000 } : null
  const jamNow = (): Jam | null => {
    if (!jam) return null
    const others = [
      { id: 'mara', name: 'Mara', image: cover(1), host: !jam.mine },
      { id: 'jonas', name: 'Jonas K.', image: null, host: false },
      { id: 'lea', name: 'Lea', image: cover(4), host: false }
    ].slice(0, Math.min(3, Math.floor((Date.now() - jam.since) / 6000) + (jam.mine ? 0 : 1)))
    return { id: jam.id, token: jam.token, link: jamLink(jam.token), code: jamCode(jam.token), mine: jam.mine, members: [{ id: 'me', name: 'Du', image: cover(2), host: jam.mine }, ...others] }
  }
  let queuedCount = 0
  const likes = new Set([tracks[1].uri])
  /** Tracks per playlist. */
  const held: Record<string, Set<string>> = { 'spotify:playlist:mock1': new Set([tracks[0].uri]) }
  // `?slow=2000` makes every answer take that long, `?flaky` makes every other question fail and
  // `?offline` all of them.
  const delay = Number(params.get('slow')) || 150
  let asked = 0
  const fails = (): boolean => params.has('offline') || (params.has('flaky') && asked++ % 2 === 0)
  const later = <T>(value: T): Promise<T> => new Promise((done, fail) => setTimeout(() => (fails() ? fail(new Error('Spotify hat nicht geantwortet.')) : done(value)), delay))

  const api: EngineApi = {
    search: () => later({ tracks: tracks.slice(0, 6), artists: [0, 1, 2, 3, 4].map((i) => entity('artist', i, TITLES[i][1], 'Künstler')), albums: [0, 1, 2, 3].map((i) => entity('album', i, `Album ${i + 1}`, TITLES[i][1])), playlists: library.filter((e) => e.kind === 'playlist') }),
    library: () => later(library),
    playlist: (uri) =>
      uri === DJ_URI
        ? later({ ...list(uri, 'playlist', 'DJ', 'Spotify'), tracks: [], total: 0, editable: false })
        : later(list(uri, uri.includes('collection') ? 'collection' : 'playlist', uri.includes('collection') ? 'Lieblingssongs' : 'Late Night Drive', 'Du')),
    album: (uri) => later(list(uri, 'album', 'Album 1', 'Nova Lane · 2025')),
    moreTracks: (_uri, offset) => {
      const covered = Math.max(0, Math.min(STRETCH, LIST_TOTAL - offset))
      // Named after where they are in the list, so that a track shown twice or left out is plain to see.
      const shown = Array.from({ length: Math.max(0, covered - 2) }, (_, i) => {
        const t = tracks[(offset + i) % tracks.length]
        return { ...t, name: `${t.name} (${offset + i + 1})`, uid: `entry${offset + i}` }
      })
      return later({ tracks: shown, covered })
    },
    artist: (uri) => later<ArtistPage>({ uri, name: 'Nova Lane', image: cover(4), topTracks: tracks.slice(0, 5), albums: [0, 1, 2, 3].map((i) => entity('album', i, `Album ${i + 1}`, String(2022 + i))) }),
    // `?clip=<address>` gives every track that clip, for looking at the video layout.
    clip: () => later(params.get('clip')),
    lyrics: () => later(params.has('nolyrics') ? null : { synced: true, lines: LINES.map((text, i) => ({ t: 20_000 + i * 5000, text })) }),
    async play(request) {
      const track = tracks.find((t) => t.uri === (request.trackUri ?? request.contextUri)) ?? tracks[0]
      set({ track, isPlaying: true, positionMs: 0, contextUri: request.contextUri, djSpeaking: false, activeHere: true })
    },
    async queueAdd(uri) {
      const track = tracks.find((t) => t.uri === uri)
      // Behind what was queued before, in front of the rest of the list, as Spotify does it.
      const at = state.queue.filter((t) => t.queued).length
      if (track) set({ queue: [...state.queue.slice(0, at), { ...track, uid: `q${++queuedCount}`, queued: true, provider: 'queue' }, ...state.queue.slice(at)] })
    },
    async queueMove(entry, place) {
      await later(undefined)
      const queue = rearranged(state.queue, entry, place)
      if (!queue) throw new Error('Dieser Titel ist nicht mehr in der Warteschlange.')
      set({ queue: queue.map((t) => (t.provider === 'queue' ? { ...t, queued: true } : t)) })
    },
    async queueInsert(uri, place) {
      await api.queueAdd(uri)
      if (place) await api.queueMove({ uri, uid: `q${queuedCount}`, provider: 'queue' }, place)
    },
    // `?nojump` makes every jump within the queue fail, the way Spotify not following one would.
    async skipTo(entry) {
      await later(undefined)
      const at = state.queue.findIndex((t) => (entry.uid ? t.uid === entry.uid : t.uri === entry.uri))
      if (at < 0 || params.has('nojump')) throw new Error('Spotify ist nicht zu diesem Titel gesprungen.')
      set({ track: state.queue[at], queue: state.queue.slice(at + 1), positionMs: 0, isPlaying: true, djSpeaking: false })
    },
    toggle: async () => set({ isPlaying: !state.isPlaying }),
    pause: async () => set({ isPlaying: false }),
    resume: async () => set({ isPlaying: true }),
    next: async () => set({ track: state.queue[0] ?? state.track, queue: state.queue.slice(1), positionMs: 0, djSpeaking: false }),
    previous: async () => set({ positionMs: 0 }),
    seek: async (ms) => set({ positionMs: ms }),
    setShuffle: async (shuffle) => set({ shuffle }),
    setRepeat: async (repeat) => set({ repeat }),
    setVolume: async (volume) => set({ volume }),
    takeOver: async () => set({ activeHere: true, devices: state.devices.map((d) => ({ ...d, active: d.here })) }),
    transferTo: async (id) => set({ activeHere: id === 'here', activeDevice: state.devices.find((d) => d.id === id)?.name ?? null, devices: state.devices.map((d) => ({ ...d, active: d.id === id })) }),
    playlistAdd: async (uri, uris) => uris.forEach((track) => (held[uri] ??= new Set()).add(track)),
    playlistRemove: async (uri, items) => items.forEach((item) => held[uri]?.delete(item.uri)),
    likedAdd: async (uris) => uris.forEach((uri) => likes.add(uri)),
    likedRemove: async (uris) => uris.forEach((uri) => likes.delete(uri)),
    liked: (uris) => later(uris.map((uri) => likes.has(uri))),
    containing: (track, uris) => later(Object.fromEntries(uris.map((uri) => [uri, held[uri]?.has(track) === true]))),
    jam: () => later(jamNow()),
    async jamStart() {
      await later(undefined)
      jam ??= { id: 'mockjam', token: 'M0ckJamT0ken', mine: true, since: Date.now() }
      return jamNow()!
    },
    async jamJoin(token) {
      await later(undefined)
      if (token === 'closed') throw new Error('Diesen Jam gibt es nicht mehr.')
      jam = { id: 'theirs', token, mine: false, since: Date.now() - 60_000 }
      return jamNow()!
    },
    async jamLeave() {
      await later(undefined)
      jam = null
    },
    logout: async () => setStatus({ loggedIn: false })
  }

  // `?lag=ms` has commands take effect that much later, the way they do with Spotify in between.
  // `?refuse` has every one of them fail after that time, and nothing change.
  const lag = Number(params.get('lag')) || 0
  if (lag > 0 || params.has('refuse')) {
    const commands = ['play', 'queueAdd', 'toggle', 'pause', 'resume', 'next', 'previous', 'seek', 'setShuffle', 'setRepeat', 'setVolume', 'likedAdd', 'likedRemove', 'playlistAdd', 'playlistRemove'] as const
    for (const name of commands) {
      const command = api[name] as (...args: unknown[]) => Promise<void>
      const late = async (...args: unknown[]): Promise<void> => {
        await new Promise((done) => setTimeout(done, lag))
        if (params.has('refuse')) throw new Error('Spotify hat nicht geantwortet.')
        return command(...args)
      }
      Object.assign(api, { [name]: late })
    }
  }

  let autostart = false
  return {
    api,
    onState(handler) {
      stateHandlers.add(handler)
      setTimeout(() => handler(structuredClone(state)), 0)
      return () => stateHandlers.delete(handler)
    },
    onStatus(handler) {
      statusHandlers.add(handler)
      setTimeout(() => handler(status), 0)
      return () => statusHandlers.delete(handler)
    },
    // `?nologin` is a login that cannot even be opened. With `?native` the login goes through after a while.
    async showLogin(visible) {
      if (visible && params.has('nologin')) throw new Error('Es wurde kein Browser gefunden.')
      if (visible && status.sound === 'login') setTimeout(() => setStatus({ sound: 'ready' }), 800)
      else if (visible && status.native) setTimeout(() => setStatus({ loggedIn: true, ready: true, problem: undefined }), 2500)
    },
    shell: {
      native: params.has('chrome'),
      minimize() {},
      toggleMaximize() {},
      close() {},
      miniPlayer: async () => {},
      setCloseToTray: async () => {},
      jamInvitation: async (link) => {
        await new Promise((done) => setTimeout(done, 400))
        if (link.endsWith('/nowhere')) throw new Error('Dieser Link führt in keinen Jam.')
        return 'Fr0mSh0rtLink'
      },
      autostart: async () => autostart,
      setAutostart: async (enabled) => void (autostart = enabled),
      resetSession: async () => setStatus({ loggedIn: false }),
      // The preview has one page for both engines: starting anew with the other one is another address.
      async restart() {
        const address = new URL(location.href)
        if (status.native) address.searchParams.delete('native')
        else address.searchParams.set('native', '')
        location.href = address.href
      },
      version: async () => 'Vorschau',
      // `?update` pretends a newer version is out.
      checkUpdate: async (dev) => (params.has('update') ? (dev ? '9.9.9-dev.3' : '9.9.9') : null),
      installUpdate: () => new Promise((_done, fail) => setTimeout(() => fail(new Error('In der Vorschau gibt es kein Update.')), 1500))
    }
  }
}
