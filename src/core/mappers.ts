// Turns the answers of Spotify's internal interfaces into the app's own types.
// These shapes are undocumented and may change, so every access is defensive: a missing
// field yields an empty value, never an exception.

import { hexToId } from './ids'
import { DJ_URI, kindOf, type Artist, type ArtistPage, type Device, type Entity, type Lyrics, type PlayerState, type SearchResults, type Track, type TrackList } from './protocol'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

/** Cluster metadata sometimes carries `spotify:image:<id>` instead of a URL. */
export function imageUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null
  return value.startsWith('spotify:image:') ? 'https://i.scdn.co/image/' + value.slice('spotify:image:'.length) : value
}

/**
 * Picks a mid-sized image: sharp enough for a card, without loading the largest file.
 * @param atLeast the smallest width that will do; the smallest image at least that wide is taken
 */
function pickImage(sources: Json, atLeast = 300): string | null {
  if (!Array.isArray(sources) || sources.length === 0) return null
  const sized = sources.filter((s) => s?.url)
  if (sized.length === 0) return null
  const sorted = [...sized].sort((a, b) => (a.width ?? a.maxWidth ?? 0) - (b.width ?? b.maxWidth ?? 0))
  return (sorted.find((s) => (s.width ?? s.maxWidth ?? 0) >= atLeast) ?? sorted.at(-1)).url
}

/** A row shows its picture at 36 to 48 pixels; this is the least that still looks sharp there. */
const THUMB_PX = 64

/**
 * The small version of a picture, for rows of a list: a few kilobytes instead of the tens or hundreds
 * of the one a card or the stage shows. Nothing where Spotify offers no smaller one than `main`.
 */
function thumbOf(sources: Json, main: string | null): { thumb?: string } {
  const small = pickImage(sources, THUMB_PX)
  return small && small !== main ? { thumb: small } : {}
}

/** The artists one by one, for linking each to its page; nothing if none of them has one. */
function artistList(artists: Json): { artistList?: Artist[] } {
  const list: Artist[] = (artists?.items ?? [])
    .filter((a: Json) => a?.profile?.name)
    .map((a: Json) => ({ name: a.profile.name, ...(typeof a.uri === 'string' ? { uri: a.uri } : {}) }))
  return list.some((artist) => artist.uri) ? { artistList: list } : {}
}

const artistNames = (artists: Json): string =>
  (artists?.items ?? [])
    .map((a: Json) => a?.profile?.name)
    .filter(Boolean)
    .join(', ')

export function trackFromGql(data: Json, fallback: { cover?: string | null; album?: string; albumUri?: string } = {}, uid?: string): Track | null {
  if (typeof data?.uri !== 'string' || !data.uri.startsWith('spotify:track:')) return null
  const album = data.albumOfTrack
  const cover = pickImage(album?.coverArt?.sources)
  return {
    uri: data.uri,
    uid,
    name: data.name ?? '',
    artists: artistNames(data.artists),
    artistUri: data.artists?.items?.[0]?.uri,
    ...artistList(data.artists),
    album: album?.name ?? fallback.album ?? '',
    albumUri: album?.uri ?? fallback.albumUri,
    cover: cover ?? fallback.cover ?? null,
    ...thumbOf(album?.coverArt?.sources, cover),
    durationMs: data.duration?.totalMilliseconds ?? data.trackDuration?.totalMilliseconds ?? 0
  }
}

export function entityFromGql(wrapper: Json): Entity | null {
  const data = wrapper?.data ?? wrapper
  const uri = data?.uri ?? wrapper?._uri
  if (typeof uri !== 'string') return null
  const kind = kindOf(uri)
  if (kind === 'artist') {
    const image = pickImage(data.visuals?.avatarImage?.sources)
    return { uri, kind, name: data.profile?.name ?? '', subtitle: 'Künstler', image, ...thumbOf(data.visuals?.avatarImage?.sources, image) }
  }
  if (kind === 'album') {
    const image = pickImage(data.coverArt?.sources)
    return { uri, kind, name: data.name ?? '', subtitle: artistNames(data.artists) || 'Album', image, ...thumbOf(data.coverArt?.sources, image) }
  }
  if (kind === 'playlist') {
    const image = pickImage(data.images?.items?.[0]?.sources)
    return {
      uri,
      kind,
      name: data.name ?? '',
      subtitle: data.ownerV2?.data?.name ?? 'Playlist',
      image,
      ...thumbOf(data.images?.items?.[0]?.sources, image),
      editable: canEdit(data)
    }
  }
  if (kind === 'collection') {
    const image = pickImage(data.image?.sources)
    return { uri, kind, name: data.name ?? 'Lieblingssongs', subtitle: data.count != null ? `${data.count} Songs` : 'Playlist', image, ...thumbOf(data.image?.sources, image) }
  }
  return null
}

const notNull = <T>(value: T | null): value is T => value !== null

function canEdit(playlist: Json): boolean | undefined {
  const value: unknown = playlist?.currentUserCapabilities?.canEditItems
  return typeof value === 'boolean' ? value : undefined
}

/** @param top answer of `searchTopResultsList` (mixed hits), @param tracks answer of `searchTracks` */
export function searchFromGql(top: Json, tracks: Json): SearchResults {
  const out: SearchResults = { tracks: [], artists: [], albums: [], playlists: [] }
  const seen = new Set<string>()
  const addTrack = (data: Json): void => {
    const track = trackFromGql(data)
    if (track && !seen.has(track.uri)) {
      seen.add(track.uri)
      out.tracks.push(track)
    }
  }
  const hits: Json[] = top?.searchV2?.topResultsV2?.itemsV2 ?? []
  for (const hit of hits) {
    const data = hit?.item?.data
    if (typeof data?.uri !== 'string') continue
    if (data.uri.startsWith('spotify:track:')) {
      addTrack(data)
      continue
    }
    const entity = entityFromGql(hit.item)
    if (entity?.kind === 'artist') out.artists.push(entity)
    else if (entity?.kind === 'album') out.albums.push(entity)
    else if (entity?.kind === 'playlist') out.playlists.push(entity)
  }
  for (const item of tracks?.searchV2?.tracksV2?.items ?? []) addTrack(item?.item?.data)
  return out
}

export function libraryFromGql(data: Json): Entity[] {
  // An entry Spotify can no longer describe (a deleted playlist, say) arrives without a name.
  return (data?.me?.libraryV3?.items ?? []).map((entry: Json) => entityFromGql(entry?.item)).filter(notNull).filter((entity: Entity) => entity.name.trim() !== '')
}

export function playlistFromGql(data: Json, uri: string): TrackList {
  const list = data?.playlistV2 ?? {}
  const items: Json[] = list.content?.items ?? []
  return {
    uri: list.uri ?? uri,
    contextUri: list.uri ?? uri,
    kind: kindOf(uri) ?? 'playlist',
    name: list.name ?? (kindOf(uri) === 'collection' ? 'Lieblingssongs' : ''),
    subtitle: list.ownerV2?.data?.name ?? '',
    image: pickImage(list.images?.items?.[0]?.sources),
    tracks: items.map((item) => trackFromGql(item?.itemV2?.data, {}, item?.uid)).filter(notNull),
    total: list.content?.totalCount ?? items.length,
    covered: items.length,
    editable: canEdit(list)
  }
}

export function albumFromGql(data: Json): TrackList {
  const album = data?.albumUnion ?? {}
  const cover = pickImage(album.coverArt?.sources)
  const items: Json[] = album.tracksV2?.items ?? []
  const year = typeof album.date?.isoString === 'string' ? album.date.isoString.slice(0, 4) : ''
  return {
    uri: album.uri ?? '',
    contextUri: album.uri ?? '',
    kind: 'album',
    name: album.name ?? '',
    subtitle: [artistNames(album.artists), year].filter(Boolean).join(' · '),
    image: cover,
    tracks: items.map((item) => trackFromGql(item?.track, { cover, album: album.name, albumUri: album.uri }, item?.uid)).filter(notNull),
    total: album.tracksV2?.totalCount ?? items.length,
    covered: items.length
  }
}

export function artistFromGql(data: Json): ArtistPage {
  const artist = data?.artistUnion ?? {}
  const disco = artist.discography ?? {}
  const releases: Json[] = [
    ...(disco.popularReleasesAlbums?.items ?? []),
    ...(disco.albums?.items ?? []).flatMap((group: Json) => group?.releases?.items ?? [])
  ]
  const seen = new Set<string>()
  const albums: Entity[] = []
  for (const release of releases) {
    if (typeof release?.uri !== 'string' || seen.has(release.uri)) continue
    seen.add(release.uri)
    const year = release.date?.year ?? (typeof release.date?.isoString === 'string' ? release.date.isoString.slice(0, 4) : '')
    albums.push({ uri: release.uri, kind: 'album', name: release.name ?? '', subtitle: String(year || 'Album'), image: pickImage(release.coverArt?.sources) })
  }
  return {
    uri: artist.uri ?? '',
    name: artist.profile?.name ?? '',
    image: pickImage(artist.visuals?.avatarImage?.sources),
    topTracks: (disco.topTracks?.items ?? []).map((item: Json) => trackFromGql(item?.track)).filter(notNull),
    albums
  }
}

export function lyricsFromJson(json: Json): Lyrics | null {
  const lines: Json[] = json?.lyrics?.lines ?? []
  if (lines.length === 0) return null
  return {
    synced: json.lyrics.syncType === 'LINE_SYNCED' || json.lyrics.syncType === 'SYLLABLE_SYNCED',
    // Spotify marks instrumental gaps with a lone note sign.
    lines: lines.map((line) => ({ t: Number(line.startTimeMs) || 0, text: line.words === '♪' ? '' : String(line.words ?? '') }))
  }
}

const uriFromGid = (kind: string, gid: unknown): string | undefined => {
  const id = typeof gid === 'string' ? hexToId(gid) : null
  return id ? `spotify:${kind}:${id}` : undefined
}

/**
 * @param json answer of the metadata service for one track
 * @param uri the track that was asked for
 */
export function trackFromMetadata(json: Json, uri: string): Track | null {
  if (typeof json?.name !== 'string' || !json.name) return null
  const artists: Json[] = Array.isArray(json.artist) ? json.artist : []
  const images: Json[] = (json.album?.cover_group?.image ?? []).filter((image: Json) => typeof image?.file_id === 'string')
  const largest = [...images].sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]
  const small = [...images].sort((a, b) => (a.width ?? 0) - (b.width ?? 0)).find((image) => (image.width ?? 0) >= THUMB_PX && image !== largest)
  return {
    uri,
    name: json.name,
    artists: artists.map((a) => a?.name).filter(Boolean).join(', '),
    artistUri: uriFromGid('artist', artists[0]?.gid),
    album: json.album?.name ?? '',
    albumUri: uriFromGid('album', json.album?.gid),
    cover: largest ? 'https://i.scdn.co/image/' + largest.file_id : null,
    ...(small ? { thumb: 'https://i.scdn.co/image/' + small.file_id } : {}),
    durationMs: Number(json.duration) || 0
  }
}

/** Fills in what the shared state left out about a track, from separately loaded details. */
export function completeTrack(track: Track, details: Track | undefined): Track {
  if (!details) return track
  return {
    ...track,
    name: track.name || details.name,
    artists: track.artists || details.artists,
    artistUri: track.artistUri ?? details.artistUri,
    album: track.album || details.album,
    albumUri: track.albumUri ?? details.albumUri,
    cover: track.cover ?? details.cover,
    ...((track.thumb ?? details.thumb) ? { thumb: track.thumb ?? details.thumb } : {}),
    durationMs: track.durationMs || details.durationMs
  }
}

function trackFromCluster(entry: Json, fallbackDuration?: unknown): Track | null {
  if (typeof entry?.uri !== 'string' || !entry.uri.startsWith('spotify:track:')) return null
  const meta = entry.metadata ?? {}
  const cover = imageUrl(meta.image_large_url) ?? imageUrl(meta.image_url) ?? imageUrl(meta.image_small_url)
  const small = imageUrl(meta.image_small_url)
  return {
    uri: entry.uri,
    uid: entry.uid || undefined,
    name: meta.title ?? '',
    artists: meta.artist_name ?? '',
    artistUri: meta.artist_uri,
    album: meta.album_title ?? '',
    albumUri: meta.album_uri,
    cover,
    ...(small && small !== cover ? { thumb: small } : {}),
    durationMs: Number(meta.duration ?? fallbackDuration) || 0,
    ...(entry.provider === 'queue' || meta.is_queued === 'true' ? { queued: true } : {}),
    ...(typeof entry.provider === 'string' ? { provider: entry.provider } : {})
  }
}

const NARRATION_HINT = /narrat|commentary/i

/**
 * Whether the entry playing in the DJ's context is the DJ talking rather than a song. Spotify does not
 * document how it marks that, so two signs count: an entry that is not a track at all, or track details
 * that mention narration.
 */
function isNarration(entry: Json): boolean {
  if (typeof entry?.uri !== 'string' || !entry.uri) return false
  if (!entry.uri.startsWith('spotify:track:')) return entry.uri !== 'spotify:delimiter'
  return Object.entries(entry.metadata ?? {}).some(([key, value]) => NARRATION_HINT.test(key) && value !== 'false' && value !== '')
}

/** Stands in for a song while the DJ talks, so the player keeps showing something. */
function narrationFromCluster(entry: Json, fallbackDuration?: unknown): Track {
  const meta = entry.metadata ?? {}
  return {
    uri: entry.uri,
    name: 'DJ Ben',
    artists: 'Dein DJ von Spotify',
    album: '',
    cover: imageUrl(meta.image_large_url) ?? imageUrl(meta.image_url) ?? imageUrl(meta.image_small_url),
    durationMs: Number(meta.duration ?? fallbackDuration) || 0
  }
}

const DEVICE_KINDS: Record<string, Device['kind']> = {
  COMPUTER: 'computer',
  SMARTPHONE: 'phone',
  TABLET: 'phone',
  SPEAKER: 'speaker',
  AVR: 'speaker',
  STB: 'tv',
  TV: 'tv',
  CAST_VIDEO: 'tv',
  CAST_AUDIO: 'speaker',
  GAME_CONSOLE: 'tv'
}

/** The user's devices that can play, this app first. */
export function devicesFromCluster(cluster: Json, ownDevice: string | null): Device[] {
  const active: string | null = cluster?.active_device_id || null
  const devices: Device[] = []
  for (const [id, device] of Object.entries<Json>(cluster?.devices ?? {})) {
    // What is left out of Spotify's answer is "no" as well, so a device that hides is looked for by that.
    if (!device || device.can_play === false || device.capabilities?.hidden === true) continue
    devices.push({
      id,
      name: typeof device.name === 'string' && device.name ? device.name : 'Unbenanntes Gerät',
      kind: DEVICE_KINDS[String(device.device_type ?? '').toUpperCase()] ?? 'other',
      active: id === active,
      here: id === ownDevice
    })
  }
  return devices.sort((a, b) => Number(b.here) - Number(a.here) || a.name.localeCompare(b.name))
}

const MAX_QUEUE = 50

/** Whether the device the shared state calls active still exists. If not, nothing is playing anywhere. */
export function hasLiveDevice(cluster: Json, ownDevice: string | null): boolean {
  const active: string | null = cluster?.active_device_id || null
  return active !== null && (active === ownDevice || !!cluster?.devices?.[active])
}

/**
 * @param cluster Spotify's "connect state": the playback state shared by all of the user's devices
 * @param ownDevice this app's device id
 * @param now `Date.now()`
 * @param received `Date.now()` when the cluster arrived, if that was earlier
 */
export function stateFromCluster(cluster: Json, ownDevice: string | null, now: number, received = now): PlayerState {
  const ps = cluster?.player_state ?? {}
  const active: string | null = cluster?.active_device_id || null
  const device = active ? (cluster?.devices?.[active] ?? null) : null
  // With no device playing, the volume is that of this app: it is what a command would go to.
  const heard = device ?? (ownDevice ? (cluster?.devices?.[ownDevice] ?? null) : null)
  // After the app was closed mid-track, Spotify keeps saying "playing" for a device that is gone.
  const isPlaying = ps.is_playing === true && ps.is_paused !== true && hasLiveDevice(cluster, ownDevice)
  // The position is valid at the server's `timestamp`; the server's own clock tells how stale it is,
  // which avoids depending on this machine's clock being in sync with Spotify's.
  // Spotify only says something when something changes; since it did, the track has played on.
  const age = isPlaying ? Math.max(0, Number(cluster?.server_timestamp_ms ?? ps.timestamp) - Number(ps.timestamp)) + Math.max(0, now - received) : 0
  const options = ps.options ?? {}
  const djSpeaking = ps.context_uri === DJ_URI && isNarration(ps.track)
  return {
    // A talking DJ that is not a track would otherwise look like nothing playing at all.
    track: trackFromCluster(ps.track, ps.duration) ?? (djSpeaking ? narrationFromCluster(ps.track, ps.duration) : null),
    isPlaying,
    positionMs: (Number(ps.position_as_of_timestamp) || 0) + (Number.isFinite(age) ? age : 0),
    at: now,
    shuffle: options.shuffling_context === true,
    repeat: options.repeating_track ? 'track' : options.repeating_context ? 'context' : 'off',
    volume: typeof heard?.volume === 'number' ? Math.min(1, heard.volume / 65535) : null,
    queue: ((ps.next_tracks ?? []) as Json[]).map((entry) => trackFromCluster(entry)).filter(notNull).slice(0, MAX_QUEUE),
    contextUri: ps.context_uri || null,
    djSpeaking,
    activeHere: active !== null && active === ownDevice,
    activeDevice: device?.name ?? null,
    devices: devicesFromCluster(cluster, ownDevice)
  }
}
