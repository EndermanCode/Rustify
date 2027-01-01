// What the UI can ask for, implemented against the web player's internal interfaces.

import { canvasRequest, clipUrlIn, retarget } from '../core/canvas'
import { albumFromGql, artistFromGql, hasLiveDevice, libraryFromGql, lyricsFromJson, playlistFromGql, searchFromGql } from '../core/mappers'
import { isAt, isEntry, rearranged } from '../core/queue'
import { kindOf, type EngineApi, type Entity, type PlayRequest, type QueueEntry, type QueuePlace, type RepeatMode, type TrackList } from '../core/protocol'
import * as jams from './jam'
import * as follow from './jamFollow'
import * as membership from './membership'
import * as mutations from './mutations'
import { forgetStored, navigate, nextAnswer, pageFetch, session, sessionReady, songElement } from './net'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

const WG = 'https://spclient.wg.spotify.com'
/** Clips already looked up; null means the track has none. */
const clips = new Map<string, string | null>()
const LIKED = 'spotify:collection:tracks'
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const idOf = (uri: string): string => uri.split(':').at(-1) ?? ''
const routeOf = (uri: string): string => (uri === LIKED ? '/collection/tracks' : '/' + uri.split(':').slice(1).join('/'))

/** How long one request may take before it counts as lost. */
const REQUEST_TIMEOUT_MS = 10_000
/** A request that failed for a reason that may pass (network, too many requests, a server error) is tried again after these pauses. */
const RETRY_AFTER_MS = [400, 1200]
const PAGE_TIMEOUT_MS = 12_000

/**
 * Asks Spotify the way the page was seen asking, with other variables. Gives the answer, or undefined
 * if the page has not shown how yet or the answer is no good.
 */
async function byTemplate(op: string, setVariables: (variables: Json) => void): Promise<Json | undefined> {
  const template = session.templates[op]
  if (!template || !(await sessionReady('gql')) || !session.gqlHeaders) return undefined
  const body = structuredClone(template.body)
  setVariables((body.variables ??= {}))
  let renewed = false
  for (let attempt = 0; attempt <= RETRY_AFTER_MS.length; attempt++) {
    const pause = RETRY_AFTER_MS[attempt]
    let res: Response
    try {
      res = await pageFetch(template.url, {
        method: 'POST',
        headers: { ...session.gqlHeaders, 'content-type': 'application/json;charset=UTF-8' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
    } catch {
      // The network failed or the time ran out.
      if (pause === undefined) return undefined
      await sleep(pause)
      continue
    }
    if (res.ok) return (await res.json().catch(() => null))?.data ?? undefined
    if (res.status === 401 && !renewed) {
      // Token expired while the page was idle: any navigation makes the page fetch a fresh one.
      renewed = true
      await onPage(async () => {
        navigate(location.pathname === '/' ? '/search' : '/')
        await sleep(1500)
      })
    } else if ((res.status === 429 || res.status >= 500) && pause !== undefined) {
      const wanted = Number(res.headers.get('retry-after')) * 1000
      await sleep(wanted > 0 ? Math.min(wanted, 5000) : pause)
    } else return undefined
  }
  return undefined
}

// Spotify's page is one page: two requests sending it to two places at once would each lose the
// other's answer. Whatever needs the page to go somewhere waits its turn.
let pageTurn: Promise<unknown> = Promise.resolve()
function onPage<T>(work: () => Promise<T>): Promise<T> {
  const mine = pageTurn.then(work)
  pageTurn = mine.catch(() => {})
  return mine
}

/** Sends the page to `route`, which makes it run the operation itself, and gives the answer it gets. */
function viaPage(op: string, route: string, matches?: (variables: Json) => boolean): Promise<Json> {
  return onPage(async () => {
    // A page that is still loading cannot be sent anywhere yet.
    await sessionReady('gql')
    const answer = nextAnswer(op, PAGE_TIMEOUT_MS, matches)
    // The answer may fail while the page is still being moved; that is dealt with where it is awaited.
    answer.catch(() => {})
    // Navigating to the route the page is already on would not trigger a new request.
    if (location.pathname === route) {
      navigate('/')
      await sleep(150)
    }
    navigate(route)
    return answer
  })
}

interface GqlOptions {
  /** Tells the page's request that answers this one from others the page makes; it is shown the variables. */
  matches?(variables: Json): boolean
  /**
   * What to do once the page had to show how the request goes. Its own answer is for its own variables,
   * a shorter page for one. 'try' asks again with the wanted variables and settles for the page's answer
   * if that fails; 'must' is for when only the wanted variables will do, as for a later stretch of a list.
   */
  again?: 'try' | 'must'
}

/**
 * Runs one of Spotify's GraphQL operations. If the page has used the operation before, its request is
 * repeated with other variables. Otherwise the page is sent to `route`, which makes it run the operation
 * itself.
 */
async function gql(op: string, route: string, setVariables: (variables: Json) => void, { matches, again }: GqlOptions = {}): Promise<Json> {
  const direct = await byTemplate(op, setVariables)
  if (direct !== undefined) return direct
  const shown = await viaPage(op, route, matches)
  if (!again) return shown
  const wanted = await byTemplate(op, setVariables)
  if (wanted !== undefined) return wanted
  if (again === 'must') throw new Error('Spotify hat nicht geantwortet.')
  return shown
}

/** Says of a request of the page whether it is about this playlist, album or artist. */
const about =
  (uri: string) =>
  (variables: Json): boolean =>
    variables?.uri === uri

async function spFetch(url: string, init: RequestInit = {}): Promise<Response> {
  if (!(await sessionReady('sp')) || !session.spHeaders) throw new Error('Spotify-Sitzung noch nicht bereit')
  return pageFetch(url, { ...init, headers: { ...session.spHeaders, ...(init.body ? { 'content-type': 'application/json' } : {}) } })
}

/** False when the device Spotify calls active is gone, as after the app was closed while playing. */
const live = (): boolean => hasLiveDevice(session.cluster, session.deviceId)

/** The device that currently plays, falling back to this app. */
const target = (): string => (live() ? session.cluster.active_device_id : session.deviceId!)

/** Stands for this app as the device a command goes to; its real name is only known once the player is ready. */
const HERE = 'here'

/** @param to a device, `HERE`, or nothing for whichever device is playing */
async function connect(path: string, method: 'POST' | 'PUT', body: Json, to?: string): Promise<void> {
  // A command given while the player is still starting is carried out as soon as it is there.
  if (!(await sessionReady('player')) || !session.spclient || !session.deviceId) throw new Error('Player noch nicht bereit')
  const device = to === HERE ? session.deviceId : (to ?? target())
  const res = await spFetch(`${session.spclient}/connect-state/v1/${path}/from/${session.deviceId}/to/${device}`, {
    method,
    body: JSON.stringify(body)
  })
  if (!res.ok) throw new Error(`Spotify hat den Befehl abgelehnt (${res.status})`)
}

const command = (body: Json, to?: string): Promise<void> =>
  connect('player/command', 'POST', { command: { ...body, logging_params: { command_id: crypto.randomUUID().replaceAll('-', '') } } }, to)

const activeHere = (): boolean => !!session.deviceId && session.cluster?.active_device_id === session.deviceId

/** The media element of the track the shared state says is playing. */
export function currentSong(): HTMLMediaElement | null {
  const ps = session.cluster?.player_state
  const duration = Number(ps?.track?.metadata?.duration ?? ps?.duration) || undefined
  return songElement(duration)
}

/** What the shared state says, whether or not a device is there to do it. */
const intendsToPlay = (): boolean => session.cluster?.player_state?.is_playing === true && session.cluster.player_state.is_paused !== true

function isPlaying(): boolean {
  const element = activeHere() ? currentSong() : null
  if (element) return !element.paused
  return live() && intendsToPlay()
}

/** Presses one of the web player's own transport buttons. */
function press(testId: string): boolean {
  const button = document.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)
  if (!button || button.disabled) return false
  button.click()
  return true
}

/** Runs the handler the page registered for a hardware media key, if it has one. */
function mediaKey(action: MediaSessionAction, details: Partial<MediaSessionActionDetails> = {}): boolean {
  const handler = session.actionHandlers[action]
  if (!handler) return false
  try {
    handler({ action, ...details })
    return true
  } catch {
    return false
  }
}

/** Test hook: which form of "start at this track" the play command uses. */
export const tuning = { skipTo: 'all' as 'all' | 'uid' | 'uri' | 'index', license: false }

/** Where to begin, other than at the start and playing. */
interface Begin {
  positionMs?: number
  paused?: boolean
}

async function sendPlay({ contextUri, trackUri, trackUid, index }: PlayRequest, begin: Begin = {}): Promise<void> {
  const kind = kindOf(contextUri) ?? 'track'
  const skipTo: Json = {}
  const use = (key: string): boolean => tuning.skipTo === 'all' || tuning.skipTo === key
  if (trackUid && use('uid')) skipTo.track_uid = trackUid
  if (trackUri && use('uri')) skipTo.track_uri = trackUri
  if (index !== undefined && use('index')) skipTo.track_index = index
  const license = tuning.license ? session.cluster?.devices?.[session.deviceId!]?.license : undefined
  await command(
    {
      endpoint: 'play',
      context: { uri: contextUri, url: 'context://' + contextUri, metadata: {} },
      play_origin: { feature_identifier: kind, feature_version: 'reskin', referrer_identifier: kind },
      options: {
        skip_to: skipTo,
        player_options_override: {},
        ...(begin.positionMs ? { seek_to: Math.round(begin.positionMs) } : {}),
        ...(begin.paused ? { initially_paused: true } : {}),
        ...(license ? { license } : {})
      }
    },
    // Starting something always happens in this app, even if another device was playing.
    HERE
  )
}

// Every track start makes the web player fetch a DRM licence, and Spotify appears to answer a burst of
// those by refusing licences altogether. So starts are paced: at most one per START_GAP_MS, and of
// several requests arriving in that time only the latest is sent.
const START_GAP_MS = 1200
const SKIP_GAP_MS = 350
const REPEAT_WINDOW_MS = 3000
let lastSent = ''
let lastStart = 0
let lastSkip = 0
let startTimer: ReturnType<typeof setTimeout> | undefined
let waiting: { key: string; send(): Promise<void>; done(): void; fail(err: unknown): void } | null = null

/** Runs `send` once the gap since the last start has passed. `key` says what is being started. */
function paced(key: string, send: () => Promise<void>): Promise<void> {
  return new Promise((done, fail) => {
    // A double-click asks for the same thing twice; the second must not restart the track.
    if (waiting === null && key === lastSent && Date.now() - lastStart < REPEAT_WINDOW_MS) return done()
    // An older request that has not been sent yet is dropped; its caller is not told off for that.
    waiting?.done()
    waiting = { key, send, done, fail }
    if (startTimer !== undefined) return
    startTimer = setTimeout(() => {
      startTimer = undefined
      const job = waiting
      waiting = null
      if (!job) return
      lastStart = Date.now()
      lastSent = job.key
      job.send().then(job.done, (err: unknown) => {
        // Nothing was started, so asking for it again is no double click.
        if (lastSent === job.key) lastSent = ''
        job.fail(err)
      })
    }, Math.max(0, lastStart + START_GAP_MS - Date.now()))
  })
}

const playPaced = (request: PlayRequest): Promise<void> => paced(JSON.stringify(request), () => sendPlay(request))

const JUMP_CHECK_MS = 100
/** How long Spotify gets to show the track a jump asked for. */
const JUMP_TIMEOUT_MS = 5000

/**
 * Jumps ahead to an entry of the queue. Which command does that depends on where the entry comes from
 * and on who is playing:
 *
 * - An entry of the list that is playing, while this app plays: the list is started again at that
 *   entry, the same way a click on a track in a playlist starts it.
 * - Anything else (a track the user queued, the DJ's picks, another device playing): "next" with the
 *   entry named, which is how Spotify's own apps jump within the queue.
 *
 * Neither is taken on trust: what counts is that the track is playing afterwards.
 */
async function jumpTo({ uri, uid, provider }: QueueEntry): Promise<void> {
  const context: unknown = session.cluster?.player_state?.context_uri
  const inList = provider === 'context' && !!uid && typeof context === 'string' && kindOf(context) !== null
  await paced(`jump:${uid ?? ''}:${uri}`, () => {
    lastSkip = Date.now()
    if (activeHere() && inList) return sendPlay({ contextUri: context as string, trackUri: uri, trackUid: uid })
    return command({ endpoint: 'skip_next', track: { uri, ...(uid ? { uid } : {}), ...(provider ? { provider } : {}) } })
  })
  for (let waited = 0; waited < JUMP_TIMEOUT_MS; waited += JUMP_CHECK_MS) {
    if (session.cluster?.player_state?.track?.uri === uri) return
    await sleep(JUMP_CHECK_MS)
  }
  throw new Error('Spotify ist nicht zu diesem Titel gesprungen.')
}

/** How long Spotify gets to show the queue the way it was asked to be. */
const ARRANGE_TIMEOUT_MS = 5000

/**
 * Moves an entry of the queue to `place`, the way Spotify's own apps do when an entry is dragged: the
 * whole list of what comes next is sent back in its new order, together with the revision of the queue
 * it was made from. Spotify refuses it if the queue has changed in the meantime.
 */
async function arrange(entry: QueueEntry, place: QueuePlace): Promise<void> {
  const ps = session.cluster?.player_state
  const next: unknown = ps?.next_tracks
  if (!Array.isArray(next)) throw new Error('Die Warteschlange ist noch nicht da.')
  if (isAt(next, entry, place)) return
  const wanted = rearranged(next, entry, place)
  if (!wanted) throw new Error('Dieser Titel ist nicht mehr in der Warteschlange.')
  await command({ endpoint: 'set_queue', next_tracks: wanted, prev_tracks: ps.prev_tracks ?? [], queue_revision: ps.queue_revision })
  for (let waited = 0; waited < ARRANGE_TIMEOUT_MS; waited += JUMP_CHECK_MS) {
    const now: unknown = session.cluster?.player_state?.next_tracks
    // Done once it is there, or once it is no longer to come at all because it is playing by now.
    if (Array.isArray(now) && (isAt(now, entry, place) || !now.some((raw) => isEntry(raw, entry)))) return
    await sleep(JUMP_CHECK_MS)
  }
  throw new Error('Spotify hat die Warteschlange nicht umgestellt.')
}

const addToQueue = (trackUri: string): Promise<void> =>
  command({ endpoint: 'add_to_queue', track: { uri: trackUri, metadata: { is_queued: 'true' }, provider: 'queue' } })

/**
 * Puts a track into the queue at `place`. Spotify only adds to the end of what the user queued, so the
 * new entry is moved to its place once it shows up in the queue.
 */
async function insert(trackUri: string, place?: QueuePlace): Promise<void> {
  const entries = (): Json[] => (Array.isArray(session.cluster?.player_state?.next_tracks) ? session.cluster.player_state.next_tracks : [])
  const there = new Set(entries().filter((raw) => raw?.uri === trackUri).map((raw) => raw.uid))
  await addToQueue(trackUri)
  if (!place) return
  for (let waited = 0; waited < ARRANGE_TIMEOUT_MS; waited += JUMP_CHECK_MS) {
    const added = entries().find((raw) => raw?.uri === trackUri && raw.provider === 'queue' && !there.has(raw.uid))
    if (added) return arrange({ uri: trackUri, uid: added.uid || undefined, provider: added.provider }, place)
    await sleep(JUMP_CHECK_MS)
  }
  // Spotify took it in without showing where: it stays where adding put it.
}

async function skip(direction: 'next' | 'previous'): Promise<void> {
  const now = Date.now()
  if (now - lastSkip < SKIP_GAP_MS) return
  lastSkip = now
  if (activeHere()) {
    // The page's own button and media-key handler are the paths a person at the web player would use.
    if (press(direction === 'next' ? 'control-button-skip-forward' : 'control-button-skip-back')) return
    if (mediaKey(direction === 'next' ? 'nexttrack' : 'previoustrack')) return
  }
  await command({ endpoint: direction === 'next' ? 'skip_next' : 'skip_prev' })
}

const LIST_PAGE = 100
const LIBRARY_PAGE = 100
/** The library is loaded in this many pages at most; nobody's is longer, and a mistake here must not loop for ever. */
const LIBRARY_PAGES = 15

/** Sets the variables for the stretch of a list or album that starts at `offset`. */
const stretch =
  (uri: string, offset: number) =>
  (variables: Json): void => {
    variables.uri = uri
    variables.offset = offset
    variables.limit = LIST_PAGE
  }

const LIKED_KEY = 'rustify.liked'
let liked: string | null = null

/**
 * Internal address of the liked songs. Only the page knows it; it is learnt when the page loads them,
 * and kept across starts of the app.
 */
function likedUri(): string | null {
  if (liked) return liked
  try {
    liked = localStorage.getItem(LIKED_KEY)
  } catch {
    /* then it is learnt again */
  }
  return liked
}

async function likedSongs(): Promise<TrackList> {
  const address = likedUri()
  let data = address ? await byTemplate('fetchPlaylist', stretch(address, 0)) : undefined
  // An address from an earlier login answers with nothing; that counts as not knowing it.
  if (data !== undefined && !data?.playlistV2?.content) data = undefined
  if (data === undefined) {
    data = await viaPage('fetchPlaylist', '/collection/tracks')
    // What the page just asked for is the liked songs, under the address it knows them by.
    const internal: unknown = session.templates.fetchPlaylist?.body?.variables?.uri
    const learnt: unknown = typeof internal === 'string' ? internal : data?.playlistV2?.uri
    if (typeof learnt === 'string' && learnt !== LIKED) {
      liked = learnt
      try {
        localStorage.setItem(LIKED_KEY, learnt)
      } catch {
        /* then it is learnt again after the next start */
      }
    }
  }
  return { ...playlistFromGql(data, LIKED), uri: LIKED, kind: 'collection', name: 'Lieblingssongs' }
}

export const api: EngineApi = {
  async search(query) {
    const q = query.trim()
    const route = '/search/' + encodeURIComponent(q)
    const [top, tracks] = await Promise.all([
      gql('searchTopResultsList', route, (v) => (v.query = q), { matches: (v) => v?.query === q }),
      gql(
        'searchTracks',
        route + '/tracks',
        (v) => {
          v.searchTerm = q
          v.offset = 0
        },
        { matches: (v) => v?.searchTerm === q }
      ).catch(() => null)
    ])
    return searchFromGql(top, tracks)
  },

  async library() {
    const all: Entity[] = []
    const seen = new Set<string>()
    for (let page = 0; page < LIBRARY_PAGES; page++) {
      let data: Json
      try {
        data = await gql(
          'libraryV3',
          '/collection/playlists',
          (v) => {
            v.limit = LIBRARY_PAGE
            v.offset = page * LIBRARY_PAGE
            v.textFilter = ''
          },
          { again: page === 0 ? 'try' : 'must' }
        )
      } catch (err) {
        // The start of the library is better than none of it.
        if (page === 0) throw err
        break
      }
      const before = all.length
      for (const entity of libraryFromGql(data)) {
        if (seen.has(entity.uri)) continue
        seen.add(entity.uri)
        all.push(entity)
      }
      const got: number = data?.me?.libraryV3?.items?.length ?? 0
      const total: unknown = data?.me?.libraryV3?.totalCount
      // A page that is not full, or brings nothing new, was the last one.
      if (got < LIBRARY_PAGE || all.length === before || (typeof total === 'number' && (page + 1) * LIBRARY_PAGE >= total)) break
    }
    return all
  },

  async playlist(uri) {
    if (uri === LIKED) return likedSongs()
    return playlistFromGql(await gql('fetchPlaylist', routeOf(uri), stretch(uri, 0), { matches: about(uri), again: 'try' }), uri)
  },

  async album(uri) {
    return albumFromGql(await gql('getAlbum', routeOf(uri), stretch(uri, 0), { matches: about(uri), again: 'try' }))
  },

  async moreTracks(uri, offset) {
    if (uri.startsWith('spotify:album:')) {
      const { tracks, covered } = albumFromGql(await gql('getAlbum', routeOf(uri), stretch(uri, offset), { matches: about(uri), again: 'must' }))
      return { tracks, covered }
    }
    // The liked songs can only be asked for by their internal address; loading their start teaches it.
    if (uri === LIKED && !likedUri()) await likedSongs()
    const address = uri === LIKED ? likedUri() : uri
    if (!address) throw new Error('Weitere Titel konnten nicht geladen werden.')
    const { tracks, covered } = playlistFromGql(await gql('fetchPlaylist', routeOf(uri), stretch(address, offset), { matches: uri === LIKED ? undefined : about(uri), again: 'must' }), uri)
    return { tracks, covered }
  },

  async artist(uri) {
    return artistFromGql(await gql('queryArtistOverview', routeOf(uri), (v) => (v.uri = uri), { matches: about(uri) }))
  },

  async lyrics(trackUri) {
    const res = await spFetch(`${WG}/color-lyrics/v2/track/${idOf(trackUri)}?format=json&vocalRemoval=false&market=from_token`)
    if (!res.ok) return null
    return lyricsFromJson(await res.json())
  },

  async clip(trackUri) {
    if (clips.has(trackUri)) return clips.get(trackUri)!
    let url: string | null
    try {
      // The canvas service is asked for exactly this track.
      if (!(await sessionReady('sp')) || !session.spHeaders) throw new Error('Spotify-Sitzung noch nicht bereit')
      const res = await pageFetch(`${WG}/canvaz-cache/v0/canvases`, {
        method: 'POST',
        headers: { ...session.spHeaders, accept: 'application/protobuf', 'content-type': 'application/x-protobuf' },
        body: canvasRequest(trackUri)
      })
      if (!res.ok) throw new Error(`Kein Clip (${res.status})`)
      // Read byte for byte, so the address survives as the plain text it is.
      url = clipUrlIn(new TextDecoder('latin1').decode(await res.arrayBuffer()))
    } catch (err) {
      // If the service refuses, the page's own request for a clip is repeated for this track. Unless the
      // request could be pointed at this track it would return the clip of whatever the page asked for
      // last, so then there is no answer rather than a wrong one.
      let aimed = false
      const data = await byTemplate('canvas', (v) => {
        aimed = retarget(v, trackUri)
      })
      if (!data || !aimed) throw err
      url = clipUrlIn(JSON.stringify(data))
    }
    if (clips.size >= 300) clips.delete(clips.keys().next().value!)
    clips.set(trackUri, url)
    return url
  },

  play: playPaced,

  queueAdd: addToQueue,
  queueMove: arrange,
  queueInsert: insert,

  async toggle() {
    // The web player ignores a remote "resume" aimed at itself, so its own controls are used while it is
    // the active device. Other devices are controlled by command.
    if (activeHere()) {
      const playing = isPlaying()
      if (press('control-button-playpause')) return
      if (mediaKey(playing ? 'pause' : 'play')) return
    }
    // Left over from a device that is gone: the state says "playing", so taking it over continues it here.
    if (!live() && intendsToPlay()) {
      await api.takeOver().catch(() => command({ endpoint: 'resume' }, HERE))
      return
    }
    await command({ endpoint: isPlaying() ? 'pause' : 'resume' })
  },

  async pause() {
    // What the web player intends, which matters while a track is still loading and no audio runs yet.
    const intends = live() && intendsToPlay()
    if (activeHere()) {
      // The media-key handler only ever pauses, so it is safe even if nothing is playing.
      if (mediaKey('pause')) return
      // The button toggles, so it is pressed only when the player is known to be playing.
      if ((isPlaying() || intends) && press('control-button-playpause')) return
      currentSong()?.pause()
      return
    }
    if (intends) await command({ endpoint: 'pause' })
  },

  async resume() {
    if (!isPlaying()) await api.toggle()
  },

  skipTo: jumpTo,
  next: () => skip('next'),
  previous: () => skip('previous'),

  async seek(ms) {
    const position = Math.max(0, Math.round(ms))
    if (!activeHere()) return command({ endpoint: 'seek_to', value: position })
    // A remote seek aimed at itself is ignored by the web player. Its media-key handler is the page's
    // own seek, which also fetches the audio for the new position; moving the media element directly is
    // only the fallback, because the page does not expect that and can stall on unbuffered audio.
    const element = currentSong() ?? songElement()
    if (mediaKey('seekto', { seekTime: position / 1000 })) {
      if (!element) return
      await sleep(600)
      if (Math.abs(element.currentTime * 1000 - position) < 3000) return
    }
    if (element) {
      element.currentTime = position / 1000
      return
    }
    await command({ endpoint: 'seek_to', value: position })
  },

  setShuffle: (on) => command({ endpoint: 'set_shuffling_context', value: on }),

  setRepeat: (mode: RepeatMode) =>
    command({ endpoint: 'set_options', repeating_context: mode !== 'off', repeating_track: mode === 'track' }),

  async setVolume(volume, here) {
    const clamped = Math.min(1, Math.max(0, volume))
    await connect('connect/volume', 'PUT', { volume: Math.round(clamped * 65535) }, here ? HERE : undefined)
  },

  takeOver: () => connect('connect/transfer', 'POST', { transfer_options: { restore_paused: 'restore' } }, HERE),

  transferTo: (deviceId) => connect('connect/transfer', 'POST', { transfer_options: { restore_paused: 'restore' } }, deviceId),

  async playlistAdd(playlistUri, trackUris) {
    await mutations.playlistAdd(playlistUri, trackUris)
    membership.noteAdded(playlistUri, trackUris)
  },

  async playlistRemove(playlistUri, items) {
    // Without a uid every entry of the track is meant; naming the ones that are known is the surer way.
    const exact = items.flatMap((item) => {
      if (item.uid) return [item]
      const uids = membership.uidsOf(playlistUri, item.uri)
      return uids.length > 0 ? uids.map((uid) => ({ uri: item.uri, uid })) : [item]
    })
    await mutations.playlistRemove(playlistUri, exact)
    membership.noteRemoved(playlistUri, items)
  },

  likedAdd: mutations.likedAdd,
  likedRemove: mutations.likedRemove,
  liked: mutations.liked,
  containing: membership.containing,

  jam: jams.jam,
  jamStart: jams.jamStart,
  jamJoin: jams.jamJoin,
  async jamLeave() {
    follow.forget()
    await jams.jamLeave()
  },

  async logout() {
    // The next person to log in must not be shown anything of this one's.
    liked = null
    forgetStored([LIKED_KEY])
    location.href = 'https://accounts.spotify.com/logout?continue=' + encodeURIComponent('https://open.spotify.com/')
  }
}

membership.configure(async (uri, offset) => {
  const list = playlistFromGql(await gql('fetchPlaylist', routeOf(uri), stretch(uri, offset), { matches: about(uri), again: offset > 0 ? 'must' : 'try' }), uri)
  // An answer for some other playlist must not be taken for this one.
  if (list.uri !== uri) throw new Error('answer for another playlist')
  return { tracks: list.tracks, total: list.total }
})

/** Where the track playing on this device is; null if this device is not the one playing. */
function playingHere(): { trackUri: string; positionMs: number; playing: boolean } | null {
  const ps = session.cluster?.player_state
  const trackUri: unknown = ps?.track?.uri
  if (!activeHere() || typeof trackUri !== 'string') return null
  const element = currentSong()
  const playing = isPlaying()
  if (element) return { trackUri, positionMs: element.currentTime * 1000, playing }
  const stamp = Number(ps.timestamp) || Date.now()
  const position = Number(ps.position_as_of_timestamp) || 0
  return { trackUri, positionMs: playing ? position + Math.max(0, Date.now() - stamp) : position, playing }
}

/** Configures the app to play along with the host when it is a guest in a Jam. */
export function followJams(log: (message: string, data?: unknown) => void): void {
  follow.configure(
    {
      play: (request, positionMs, paused) => paced(`jam:${request.trackUri}:${Math.round(positionMs / 1000)}`, () => sendPlay(request, { positionMs, paused })),
      seek: (ms) => api.seek(ms),
      pause: () => api.pause(),
      resume: () => api.resume(),
      here: playingHere,
      guest: jams.guest
    },
    log
  )
}
