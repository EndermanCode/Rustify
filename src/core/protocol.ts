// Contract between the UI window and the engine script running inside Spotify's web player.

import type { QueuePlace } from './queue'

export type { QueuePlace }

export interface Track {
  uri: string
  /** Position marker inside a playlist; needed to start playback at exactly this entry. */
  uid?: string
  name: string
  artists: string
  artistUri?: string
  /**
   * The artists one by one, each with its page where Spotify named it; `artists` is their names
   * joined. Missing where only the joined names are known, as for what another device plays.
   */
  artistList?: Artist[]
  album: string
  albumUri?: string
  cover: string | null
  /** A small version of the cover, for rows; missing where Spotify offered none. */
  thumb?: string
  durationMs: number
  /** In the queue: put there by the user, not by the list that is playing. */
  queued?: boolean
  /** In the queue: where Spotify says the entry comes from ("context", "queue", "autoplay"). */
  provider?: string
}

export interface Artist {
  name: string
  uri?: string
}

/** What tells one entry of the queue from the others. */
export type QueueEntry = Pick<Track, 'uri' | 'uid' | 'provider'>

export type RepeatMode = 'off' | 'context' | 'track'

/** A Spotify Connect device of the user: this app, a phone, a speaker … */
export interface Device {
  id: string
  name: string
  kind: 'computer' | 'phone' | 'speaker' | 'tv' | 'other'
  active: boolean
  /** This app itself. */
  here: boolean
}

export interface PlayerState {
  track: Track | null
  isPlaying: boolean
  positionMs: number
  /** `Date.now()` at which `positionMs` was valid. Both windows share the machine clock. */
  at: number
  shuffle: boolean
  repeat: RepeatMode
  /** 0..1, or null when unknown. */
  volume: number | null
  queue: Track[]
  contextUri: string | null
  /** The DJ is talking between two songs; `track` then stands for what he says, not for a song. */
  djSpeaking: boolean
  /** False while another Spotify device (phone, desktop app) is the one playing. */
  activeHere: boolean
  activeDevice: string | null
  devices: Device[]
}

export interface EngineStatus {
  /** null until the engine knows. */
  loggedIn: boolean | null
  /** The web player has registered as a Spotify device and can take commands. */
  ready: boolean
  /**
   * Spotify is refusing playback licences for this session, which makes every track skip after a few
   * seconds. The engine pauses instead of letting that run; a fresh login lifts the block.
   */
  blocked: boolean
  /**
   * Different every time the engine script starts. A change means the engine was restarted, and with
   * it everything it was asked and had not answered yet is lost.
   */
  boot?: string
  /** The engine is Rustify's own, in Rust, and not Spotify's web player in a hidden window. */
  native?: boolean
  /**
   * Only beside Rustify's own engine: Spotify does not give this account's music to it, so Spotify's web
   * player makes the sound, and this is how it is doing. `login`: it needs a login of its own first.
   */
  sound?: 'starting' | 'login' | 'ready' | 'failed'
  /** Why there is no connection or the login failed, in words for the user. Only Rustify's own engine says so. */
  problem?: string
}

export type EntityKind = 'track' | 'artist' | 'album' | 'playlist' | 'collection'

/** A card in search results or the library. */
export interface Entity {
  uri: string
  kind: EntityKind
  name: string
  subtitle: string
  image: string | null
  /** A small version of the picture, for rows; missing where Spotify offered none. */
  thumb?: string
  /** For playlists: whether the user may add and remove tracks. Undefined when Spotify did not say. */
  editable?: boolean
}

export interface SearchResults {
  tracks: Track[]
  artists: Entity[]
  albums: Entity[]
  playlists: Entity[]
}

export interface TrackList {
  uri: string
  /** What to hand to the player to play this list; differs from `uri` for the liked songs. */
  contextUri: string
  kind: EntityKind
  name: string
  subtitle: string
  image: string | null
  tracks: Track[]
  /** How many entries the list has at Spotify, including ones that cannot be shown here. */
  total: number
  /**
   * How many of those entries `tracks` stands for. More than there are tracks if some could not be
   * shown (podcast episodes, local files); it is where loading more has to carry on from.
   */
  covered: number
  /** Whether the user may add and remove tracks. Undefined when Spotify did not say. */
  editable?: boolean
}

/** A further stretch of a list. */
export interface TrackPage {
  tracks: Track[]
  /** How many entries of the list this stretch stands for; see `TrackList.covered`. */
  covered: number
}

export interface ArtistPage {
  uri: string
  name: string
  image: string | null
  topTracks: Track[]
  albums: Entity[]
}

export interface LyricLine {
  t: number
  text: string
}

export interface Lyrics {
  synced: boolean
  lines: LyricLine[]
}

/** Someone in a Jam. */
export interface JamMember {
  id: string
  name: string
  image: string | null
  /** The one who started the Jam. */
  host: boolean
}

/** A Jam: several people listening to one queue together. */
export interface Jam {
  id: string
  /** What invites into it; part of `link`. */
  token: string
  /** The link to send to whoever should join. */
  link: string
  /** Address of a picture of the invitation that Spotify's apps can scan. */
  code: string
  /** This account started it, and ends it for everyone by leaving. */
  mine: boolean
  members: JamMember[]
}

export interface PlayRequest {
  /** Album, playlist, artist or single track to play. */
  contextUri: string
  /** Start at this track inside the context. */
  trackUri?: string
  trackUid?: string
  index?: number
}

/** Everything the UI can ask the engine to do. */
export interface EngineApi {
  search(query: string): Promise<SearchResults>
  library(): Promise<Entity[]>
  playlist(uri: string): Promise<TrackList>
  album(uri: string): Promise<TrackList>
  /** Further tracks of a playlist or album, starting at entry `offset` of the list as Spotify counts it. */
  moreTracks(uri: string, offset: number): Promise<TrackPage>
  artist(uri: string): Promise<ArtistPage>
  lyrics(trackUri: string): Promise<Lyrics | null>
  /** Address of the track's short looping video clip, or null if it has none. */
  clip(trackUri: string): Promise<string | null>
  play(request: PlayRequest): Promise<void>
  queueAdd(trackUri: string): Promise<void>
  /** Moves an entry of the queue to another place in it. Fails if Spotify does not end up with it there. */
  queueMove(entry: QueueEntry, place: QueuePlace): Promise<void>
  /** Puts a track into the queue at that place; without one, where Spotify puts what is added. */
  queueInsert(trackUri: string, place?: QueuePlace): Promise<void>
  /**
   * Jumps ahead to an entry of the queue, leaving out what is before it. Fails if Spotify does not end
   * up playing that track.
   */
  skipTo(entry: QueueEntry): Promise<void>
  toggle(): Promise<void>
  /** Pauses if something is playing; does nothing otherwise. */
  pause(): Promise<void>
  /** Starts playback if nothing is playing; does nothing otherwise. */
  resume(): Promise<void>
  next(): Promise<void>
  previous(): Promise<void>
  seek(ms: number): Promise<void>
  setShuffle(on: boolean): Promise<void>
  setRepeat(mode: RepeatMode): Promise<void>
  /** @param here set the volume of this app, whichever device is playing; otherwise that of the playing device */
  setVolume(volume: number, here?: boolean): Promise<void>
  /** Moves playback from another device into this app. */
  takeOver(): Promise<void>
  /** Moves playback to another of the user's devices. */
  transferTo(deviceId: string): Promise<void>
  playlistAdd(playlistUri: string, trackUris: string[]): Promise<void>
  /** Removes entries from a playlist; `uid` identifies one entry when a track is in it several times. */
  playlistRemove(playlistUri: string, items: { uri: string; uid?: string }[]): Promise<void>
  /** Adds tracks to the liked songs. */
  likedAdd(trackUris: string[]): Promise<void>
  likedRemove(trackUris: string[]): Promise<void>
  /** Whether each of the tracks is among the liked songs. */
  liked(trackUris: string[]): Promise<boolean[]>
  /**
   * Which of these playlists already hold the track. A playlist that could not be looked through is
   * missing from the answer.
   */
  containing(trackUri: string, playlistUris: string[]): Promise<Record<string, boolean>>
  /** The Jam this account is in, or null if it is in none. */
  jam(): Promise<Jam | null>
  /** Starts a Jam; if one is running already, that is the one given. */
  jamStart(): Promise<Jam>
  /** Joins the Jam a token invites to. */
  jamJoin(token: string): Promise<Jam>
  /** Leaves the Jam; if it is this account's own, that ends it for everyone. */
  jamLeave(): Promise<void>
  logout(): Promise<void>
}

export type EngineMethod = keyof EngineApi

export interface RpcRequest {
  id: number
  method: EngineMethod
  args: unknown[]
}

export interface RpcReply {
  id: number
  ok: boolean
  result?: unknown
  error?: string
}

export const EVENTS = {
  call: 'engine:call',
  reply: 'engine:reply',
  state: 'engine:state',
  status: 'engine:status',
  /** Sent by the UI when it starts, so the engine re-announces status and state. */
  hello: 'engine:hello',
  log: 'engine:log'
} as const

export function positionAt(state: PlayerState, now: number): number {
  if (!state.track) return 0
  const ms = state.isPlaying ? state.positionMs + (now - state.at) : state.positionMs
  return Math.min(Math.max(ms, 0), state.track.durationMs)
}

export function formatTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

/**
 * Spotify's DJ. In the library it is a playlist, but one without a track list: Spotify picks the titles
 * only while it plays, so it can be started and nothing in it can be chosen.
 */
export const DJ_URI = 'spotify:playlist:37i9dQZF1EYkqdzj48dyYq'

/**
 * What the queue shows as coming up. While the DJ plays, his picks stay a surprise: only what the user
 * queued themselves is listed.
 */
export const upcoming = (state: PlayerState): Track[] => (state.contextUri === DJ_URI ? state.queue.filter((track) => track.queued) : state.queue)

export const nextRepeat = (mode: RepeatMode): RepeatMode =>
  mode === 'off' ? 'context' : mode === 'context' ? 'track' : 'off'

export const kindOf = (uri: string): EntityKind | null => {
  const kind = uri.split(':')[1]
  if (kind === 'user' || kind === 'collection') return 'collection'
  return kind === 'track' || kind === 'artist' || kind === 'album' || kind === 'playlist' ? kind : null
}
