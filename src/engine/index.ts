// Entry point of the script injected into Spotify's web player, before any of the page's own code runs.

import { completeTrack, stateFromCluster } from '../core/mappers'
import { news, type Told } from '../core/news'
import { DJ_URI, EVENTS, type EngineStatus, type PlayerState, type RpcReply, type RpcRequest, type Track } from '../core/protocol'
import { mergeTraces, socialTraces } from '../core/discover'
import { api, currentSong, followJams } from './api'
import { installHooks, onChange, onPushed, pageFetch, pruneElements, reached, session, sessionReady, setLoggedIn, sinceStart } from './net'
import * as jams from './jam'
import * as jamFollow from './jamFollow'
import * as meta from './meta'
import * as mutations from './mutations'
import { selftest } from './selftest'

interface TauriEvents {
  emit(event: string, payload?: unknown): Promise<void>
  listen<T>(event: string, handler: (event: { payload: T }) => void): Promise<() => void>
}
declare global {
  interface Window {
    __TAURI__?: { event: TauriEvents }
    __rustifyEngine?: boolean
  }
}

const FLAGS = '__RUSTIFY_FLAGS__'
function start(): void {
  // Only the top document of Spotify's own pages; never iframes, never twice.
  if (window.top !== window || window.__rustifyEngine) return
  window.__rustifyEngine = true

  const onPlayer = location.hostname === 'open.spotify.com'
  if (onPlayer) installHooks()

  const emit = (event: string, payload: unknown): void => {
    window.__TAURI__?.event.emit(event, payload).catch(() => {})
  }
  const log = (message: string, data?: unknown): void => emit(EVENTS.log, { at: new Date().toISOString(), message, data })

  let blocked = false
  // Tells one run of this script from the next, so the UI notices when the page was loaded anew.
  const boot = crypto.randomUUID()
  /** Questions, as opposed to commands: answering one changes nothing about what is playing. */
  const QUESTIONS: ReadonlySet<string> = new Set(['search', 'library', 'playlist', 'album', 'moreTracks', 'artist', 'lyrics', 'clip', 'liked', 'containing', 'jam'])

  const status = (): EngineStatus => ({
    // Any page other than the player itself is part of the login flow.
    loggedIn: onPlayer ? session.loggedIn : false,
    ready: onPlayer && !!(session.deviceId && session.spclient && session.spHeaders && session.cluster),
    blocked,
    boot
  })

  function state(): PlayerState | null {
    if (!session.cluster) return null
    const now = Date.now()
    const next = stateFromCluster(session.cluster, session.deviceId, now, session.clusterAt)
    // The state of another device names tracks by uri only; titles and covers are loaded separately.
    // The whole queue is asked for, nearest track first: the lists in the UI scroll through all of it.
    const bare = [next.track, ...next.queue].filter((t): t is Track => !!t && t.uri.startsWith('spotify:track:') && (!t.name || !t.cover))
    if (bare.length > 0) meta.want(bare.map((t) => t.uri))
    if (next.track) next.track = completeTrack(next.track, meta.lookup(next.track.uri))
    next.queue = next.queue.map((t) => completeTrack(t, meta.lookup(t.uri)))
    // While this app is the one playing, the media element knows the position exactly.
    const el = next.activeHere ? currentSong() : null
    if (el && next.track) {
      next.positionMs = el.currentTime * 1000
      next.isPlaying = !el.paused
    }
    return next
  }

  // Where the page started; it is sent elsewhere later, to answer questions.
  const startedOn = location.pathname
  let timed = false
  let lastStatus = ''
  function announceStatus(force = false): void {
    const current = status()
    if (current.ready && !timed) {
      timed = true
      log('startup', { page: startedOn, ...reached, ready: sinceStart() })
    }
    const key = JSON.stringify(current)
    if (!force && key === lastStatus) return
    lastStatus = key
    emit(EVENTS.status, current)
  }
  // The state is announced when something about it changed, or when the UI's idea of the position
  // has drifted from the real one; see `news`.
  let told: Told | null = null
  const announceState = (always = false): void => {
    const current = state()
    if (!current) return
    const worth = news(always ? null : told, current)
    if (!worth) return
    told = worth
    emit(EVENTS.state, current)
  }

  onChange('cluster', () => {
    announceStatus()
    announceState()
  })
  onChange('status', () => announceStatus())
  onChange('media', () => announceState())

  let detailsTimer: ReturnType<typeof setTimeout> | undefined
  mutations.configure(log)
  jams.configure(log)
  followJams(log)
  onPushed('command', jamFollow.heard)
  onPushed('jam', (update) => {
    jams.heard(update)
    if (!jams.guest()) jamFollow.forget()
  })
  meta.configure({
    // Several answers arrive close together; one update covers them.
    loaded() {
      clearTimeout(detailsTimer)
      detailsTimer = setTimeout(() => announceState(), 120)
    },
    problem: (status) => log('track details failed', { status })
  })

  // Circuit breaker. A denied licence makes the web player skip to the next track, which asks for the
  // next licence, which is denied too: an endless run of skips that also keeps Spotify's block alive.
  // After two denials in a row playback is paused instead and the UI offers a fresh login.
  onChange('licence', () => {
    if (session.denialStreak === 0) {
      if (blocked) log('licence block lifted', { ...session.licences })
      blocked = false
    } else {
      log('licence denied', { streak: session.denialStreak, ...session.licences })
      if (session.denialStreak >= 2) {
        blocked = true
        void api.pause().catch(() => {})
      }
    }
    announceStatus()
  })

  async function handle(request: RpcRequest): Promise<void> {
    const reply: RpcReply = { id: request.id, ok: true }
    try {
      const method = api[request.method] as (...args: unknown[]) => Promise<unknown>
      if (typeof method !== 'function') throw new Error(`Unbekannter Befehl ${request.method}`)
      // The UI shows what was playing last time before the player is there, and takes commands. They
      // wait here until the player knows what is playing: what "play" has to do depends on it.
      if (!QUESTIONS.has(request.method) && request.method !== 'logout') await sessionReady('state')
      reply.result = await method(...request.args)
    } catch (err) {
      reply.ok = false
      reply.error = err instanceof Error ? err.message : String(err)
      log('rpc failed', { method: request.method, error: reply.error })
    }
    emit(EVENTS.reply, reply)
    // Show the effect of a command without waiting for the next regular update. Said even if nothing
    // changed: the UI shows play and pause before Spotify confirms, and has to hear when it was wrong.
    if (!QUESTIONS.has(request.method)) setTimeout(() => announceState(true), 150)
  }

  // The Tauri bridge appears shortly after this script starts.
  const wiring = setInterval(() => {
    const events = window.__TAURI__?.event
    if (!events) return
    clearInterval(wiring)
    // The UI takes the first status as the sign that it can ask; by then the asking must be heard.
    void Promise.all([
      events.listen<RpcRequest>(EVENTS.call, (event) => void handle(event.payload)),
      events.listen(EVENTS.hello, () => {
        announceStatus(true)
        announceState(true)
      })
    ]).finally(() => {
      // Whatever was announced before this point went nowhere: the bridge was not there yet.
      announceStatus(true)
      announceState(true)
    })
    if (FLAGS.includes('selftest') && onPlayer) void selftest(log, () => status().ready)
    if (FLAGS.includes('probe') && onPlayer) setTimeout(() => void probe(), 15_000)
  }, 100)

  // Diagnostics, started with RUSTIFY_PROBE=1: what the shared state and the page look like right now.
  // Only names of fields and status codes are logged, nothing personal and no tokens.
  async function probe(): Promise<void> {
    const ps = session.cluster?.player_state
    const uri: string | undefined = ps?.track?.uri
    const current = state()
    const out: Record<string, unknown> = {
      ready: status().ready,
      activeHere: session.cluster?.active_device_id === session.deviceId,
      trackKeys: Object.keys(ps?.track ?? {}),
      metadataKeys: Object.keys(ps?.track?.metadata ?? {}),
      nextMetadataKeys: Object.keys(ps?.next_tracks?.[0]?.metadata ?? {}),
      operations: Object.keys(session.templates),
      state: current && { name: !!current.track?.name, cover: !!current.track?.cover, queueNamed: current.queue.filter((t) => t.name).length, queue: current.queue.length }
    }
    if (uri) {
      try {
        out.lyrics = (await api.lyrics(uri)) ? 'found' : 'none'
      } catch (err) {
        out.lyrics = String(err)
      }
    }
    log('probe', out)
    log('probe social', await social())
  }

  // Messages and friends are not part of the web player, so the page never shows how they are asked
  // for. This records what its scripts mention of them, and whether the friends service answers this
  // session: status codes and names of fields only, nobody's name and nothing anyone wrote.
  async function social(): Promise<Record<string, unknown>> {
    const urls = mutations.scriptUrls()
    const read = await Promise.all(urls.map((url) => mutations.scriptText(url).then(socialTraces, () => null)))
    const out: Record<string, unknown> = { scripts: urls.length, unread: read.filter((traces) => !traces).length, ...mergeTraces(read.filter((traces) => !!traces)) }
    try {
      if (!session.spHeaders) throw new Error('no session')
      const res = await pageFetch(`${session.spclient ?? 'https://spclient.wg.spotify.com'}/presence-view/v1/buddylist`, { headers: session.spHeaders, signal: AbortSignal.timeout(10_000) })
      const friends: unknown = res.ok ? (await res.json())?.friends : undefined
      out.buddylist = { status: res.status, friends: Array.isArray(friends) ? friends.length : null, fields: Array.isArray(friends) ? Object.keys(friends[0] ?? {}) : [] }
    } catch (err) {
      out.buddylist = String(err)
    }
    return out
  }

  // Diagnostics for the licence problem: every track change with how long the track ran, and the running
  // count of DRM licence answers. A track that ends after a few seconds next to a rising "denied" is a skip
  // forced by Spotify, not by the user.
  let playing = { uri: '', title: '', since: Date.now() }
  let reported = ''
  function diagnose(): void {
    const track = session.cluster?.player_state?.track
    const uri: string = track?.uri ?? ''
    if (uri && uri !== playing.uri) {
      if (playing.uri) log('track', { title: playing.title, ranSeconds: Math.round((Date.now() - playing.since) / 1000), licences: { ...session.licences } })
      playing = { uri, title: String(track?.metadata?.title ?? '').slice(0, 40), since: Date.now() }
      // How Spotify marks the DJ talking is not documented; this records the shape of each of his entries
      // (names of fields only), so the detection can be checked against what really arrives.
      if (session.cluster?.player_state?.context_uri === DJ_URI) {
        log('dj entry', { kind: uri.split(':')[1], provider: track?.provider, durationMs: Number(track?.metadata?.duration) || undefined, fields: Object.keys(track?.metadata ?? {}), speaking: state()?.djSpeaking })
      }
    }
    const key = `${session.licences.ok}/${session.licences.denied}`
    if (key !== reported) {
      reported = key
      log('licences', { ...session.licences })
    }
  }

  setInterval(() => {
    diagnose()
    pruneElements()
    announceStatus()
    // Keeps the UI's clock honest and reports play/pause done on the media element.
    if (session.cluster?.player_state?.is_playing) announceState()
  }, 1000)

  // The page itself shows whether someone is logged in: guests get a login button, users their account menu.
  // This backs up the token observation, which can be missed when the page obtains its token before the hooks see it.
  if (onPlayer) {
    setInterval(() => {
      if (document.querySelector('[data-testid="login-button"]')) setLoggedIn(false)
      else if (document.querySelector('[data-testid="user-widget-link"]')) setLoggedIn(true)
    }, 1000)
  }
}

start()
