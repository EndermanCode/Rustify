// Observes the web player's own traffic. Nothing is modified: requests pass through untouched,
// and the engine only learns from them what it needs to talk to the same interfaces itself.
//
// IMPORTANT: never call Spotify's public Web API (api.spotify.com/v1) from here. Doing so with the
// web player's session makes Spotify refuse DRM licences for it until the user logs in again.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

interface GqlTemplate {
  url: string
  body: Json
}

export const session = {
  /** Regional host of the player interfaces, e.g. https://gew4-spclient.spotify.com */
  spclient: null as string | null,
  /** Headers of the page's latest authenticated request to spclient / the GraphQL host. */
  spHeaders: null as Record<string, string> | null,
  gqlHeaders: null as Record<string, string> | null,
  deviceId: null as string | null,
  /** Id of the page's connection to Spotify's push service; Spotify delivers a Jam to the device it names. */
  connectionId: null as string | null,
  loggedIn: null as boolean | null,
  cluster: null as Json,
  /** When that arrived. */
  clusterAt: 0,
  templates: {} as Record<string, GqlTemplate>,
  /** Diagnostics: the last player command the page itself sent. */
  lastPageCommand: null as Json,
  clusterUpdates: 0,
  /** DRM licence answers: Spotify skips a track whenever one is denied. */
  licences: { ok: 0, denied: 0 },
  /** Denied licences in a row, with no granted one in between. */
  denialStreak: 0,
  mediaElements: new Set<HTMLMediaElement>(),
  actionHandlers: {} as Record<string, MediaSessionActionHandler | null>
}

/** When the app was started, by the clock both windows share. The shell writes it in; without it, now will do. */
const STARTED_TEXT = '__RUSTIFY_STARTED__'
const STARTED = /^\d+$/.test(STARTED_TEXT) ? Number(STARTED_TEXT) : Date.now()
const scriptStarted = Date.now()

/**
 * How many milliseconds after the start of the app each step of getting ready was first seen. Written
 * to the log once the player is ready, so that a change to the start can be judged by numbers.
 */
export const reached: Record<string, number> = {}
export const sinceStart = (): number => Date.now() - STARTED
function reach(step: string): void {
  reached[step] ??= sinceStart()
}

/** While the page is this young, what it has not shown yet is waited for instead of given up on. */
const BOOT_MS = 20_000
const has = {
  gql: (): boolean => !!session.gqlHeaders,
  sp: (): boolean => !!session.spHeaders,
  player: (): boolean => !!(session.spHeaders && session.spclient && session.deviceId),
  state: (): boolean => has.player() && !!session.cluster
}

/**
 * Resolves once the page has shown what is needed to ask it something: its headers for lists (`gql`),
 * for lyrics and the like (`sp`), everything a player command takes (`player`), or that and what is
 * playing (`state`), by which a command decides what to do. Right after a start
 * that takes the page a few seconds. Asking earlier used to fail, or sent the page somewhere else in
 * the middle of loading, which only made it slower; now the question waits. Says whether it is there.
 */
export async function sessionReady(kind: keyof typeof has): Promise<boolean> {
  while (!has[kind]() && Date.now() - scriptStarted < BOOT_MS) await new Promise((r) => setTimeout(r, 50))
  return has[kind]()
}

type Waiter = { op: string; matches?(variables: Json): boolean; resolve(data: Json): void }
const waiters = new Set<Waiter>()
const listeners = { cluster: () => {}, status: () => {}, licence: () => {}, media: () => {} }

export function onChange(kind: keyof typeof listeners, fn: () => void): void {
  listeners[kind] = fn
}

/** What arrives over the push socket besides the shared state: commands sent to this device, and news of a Jam. */
const pushed = { command: (_command: Json) => {}, jam: (_update: Json) => {} }
export function onPushed<K extends keyof typeof pushed>(kind: K, fn: (typeof pushed)[K]): void {
  pushed[kind] = fn
}

function base64Bytes(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
}

/** The JSON a pushed payload carries, gzipped and in base64, or in base64, or as it is. */
async function payloadJson(payload: Json): Promise<Json> {
  if (payload && typeof payload === 'object' && typeof payload.compressed === 'string') {
    const stream = new Blob([base64Bytes(payload.compressed)]).stream().pipeThrough(new DecompressionStream('gzip'))
    return JSON.parse(await new Response(stream).text())
  }
  if (typeof payload === 'string') return JSON.parse(new TextDecoder().decode(base64Bytes(payload)))
  return payload
}

/** Reads one message of the push socket. The page answers it itself; this only listens in. */
async function pushedMessage(message: Json): Promise<void> {
  const connection: unknown = message?.headers?.['Spotify-Connection-Id'] ?? message?.headers?.['spotify-connection-id']
  if (typeof connection === 'string' && connection) session.connectionId = connection
  if (message?.payloads?.[0]?.cluster) setCluster(message.payloads[0].cluster)
  if (message?.type === 'request') {
    const request = await payloadJson(message.payload)
    if (request?.command) pushed.command(request.command)
  } else if (typeof message?.uri === 'string' && message.uri.includes('social-connect')) {
    for (const payload of Array.isArray(message.payloads) ? message.payloads : []) pushed.jam(await payloadJson(payload))
  }
}

/**
 * Resolves with the `data` of the next answer the page itself receives for this GraphQL operation.
 * `matches` is shown the variables of the page's request and says whether that is the one waited for;
 * the page asks for things of its own accord too.
 */
export function nextAnswer(op: string, timeoutMs: number, matches?: (variables: Json) => boolean): Promise<Json> {
  return new Promise((resolve, reject) => {
    const waiter: Waiter = {
      op,
      matches,
      resolve(data) {
        clearTimeout(timer)
        waiters.delete(waiter)
        resolve(data)
      }
    }
    const timer = setTimeout(() => {
      waiters.delete(waiter)
      reject(new Error(`Spotify hat nicht geantwortet (${op})`))
    }, timeoutMs)
    waiters.add(waiter)
  })
}

export const pageFetch: typeof fetch = window.fetch.bind(window)

const KEEP = ['authorization', 'client-token', 'app-platform', 'spotify-app-version', 'accept-language']

function headerObject(headers: HeadersInit | null | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!headers) return out
  const add = (key: string, value: string): void => {
    if (KEEP.includes(key.toLowerCase())) out[key.toLowerCase()] = value
    // The page names its push connection when it registers its device.
    else if (key.toLowerCase() === 'x-spotify-connection-id' && value) session.connectionId = value
  }
  if (headers instanceof Headers) headers.forEach((v, k) => add(k, v))
  else if (Array.isArray(headers)) for (const [k, v] of headers) add(k, v)
  else for (const [k, v] of Object.entries(headers)) add(k, v)
  return out
}

function setCluster(cluster: Json): void {
  if (!cluster?.player_state) return
  session.cluster = cluster
  session.clusterAt = Date.now()
  session.clusterUpdates++
  reach('state')
  listeners.cluster()
}

export function setLoggedIn(value: boolean): void {
  if (session.loggedIn === value) return
  session.loggedIn = value
  listeners.status()
}

function observe(url: URL, headers: Record<string, string>, body: string | null, answer: Promise<Response>): void {
  const host = url.hostname
  const path = url.pathname

  if (host === 'open.spotify.com' && path.startsWith('/api/token')) {
    answer.then(async (res) => {
      const json = await res.clone().json()
      reach('token')
      setLoggedIn(json?.isAnonymous === false)
    }).catch(() => {})
    return
  }

  if (host === 'api-partner.spotify.com' && path.includes('pathfinder')) {
    if (headers.authorization) {
      session.gqlHeaders = headers
      reach('listHeaders')
    }
    let parsed: Json = null
    try {
      parsed = body ? JSON.parse(body) : null
    } catch {
      return
    }
    const op: string | undefined = parsed?.operationName
    if (!op) return
    session.templates[op] = { url: url.toString(), body: parsed }
    storeTemplates()
    // Only a logged-in page asks for the user's library and account.
    if (op === 'libraryV3' || op === 'accountAttributes') setLoggedIn(true)
    answer.then(async (res) => {
      if (!res.ok) return
      const waiting = [...waiters].filter((w) => w.op === op && (!w.matches || w.matches(parsed.variables ?? {})))
      if (waiting.length === 0) return
      const json = await res.clone().json()
      for (const w of waiting) w.resolve(json?.data)
    }).catch(() => {})
    return
  }

  if (path.includes('/widevine-license/') && path.endsWith('/license')) {
    answer
      .then((res) => {
        if (res.ok) {
          session.licences.ok++
          session.denialStreak = 0
        } else {
          session.licences.denied++
          session.denialStreak++
        }
        listeners.licence()
      })
      .catch(() => {})
    return
  }

  if (host.endsWith('spclient.spotify.com') || host === 'spclient.wg.spotify.com') {
    // Note: guests also send a token here, so this says nothing about being logged in.
    if (headers.authorization) {
      session.spHeaders = headers
      reach('playerHeaders')
    }
    if (path.includes('/connect-state/') || path.includes('/track-playback/')) {
      if (host !== 'spclient.wg.spotify.com') session.spclient = url.origin
      const ids = /\/from\/([0-9a-f]{40})\/to\//.exec(path)
      if (ids) session.deviceId = ids[1]
      if (path.endsWith('/track-playback/v1/devices') && body) {
        try {
          const id = JSON.parse(body)?.device?.device_id
          if (typeof id === 'string') session.deviceId = id
        } catch {
          /* not JSON */
        }
      }
      if (session.deviceId) reach('device')
      if (path.includes('/player/command/') && body) {
        try {
          session.lastPageCommand = JSON.parse(body)?.command
        } catch {
          /* not JSON */
        }
      }
      if (path.includes('/connect-state/')) {
        answer.then(async (res) => {
          const json = await res.clone().json()
          setCluster(json?.cluster ?? json)
        }).catch(() => {})
      }
      listeners.status()
    }
  }
}

const TEMPLATES_KEY = 'rustify.templates'
const TEMPLATE_HOST = 'api-partner.spotify.com'
let storing: ReturnType<typeof setTimeout> | undefined

/**
 * How the page asks for things is kept from one start of the app to the next, so that the first list
 * opened after a start does not have to wait for the page to show how it is done. Only the shape of
 * the requests is kept, nothing that logs anyone in. Should Spotify have changed a request in the
 * meantime, the kept one fails, and the page is asked to show it again as before.
 */
function restoreTemplates(): void {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(TEMPLATES_KEY) ?? '{}')
    if (!stored || typeof stored !== 'object') return
    for (const [op, template] of Object.entries(stored as Record<string, Partial<GqlTemplate>>)) {
      if (typeof template?.url !== 'string' || !template.body || typeof template.body !== 'object') continue
      if (new URL(template.url).hostname !== TEMPLATE_HOST) continue
      session.templates[op] ??= { url: template.url, body: template.body }
    }
  } catch {
    // Without them the page shows how each request goes, as it always did.
  }
}

function storeTemplates(): void {
  clearTimeout(storing)
  storing = setTimeout(() => {
    try {
      localStorage.setItem(TEMPLATES_KEY, JSON.stringify(session.templates))
    } catch {
      /* not being able to keep them only costs time at the next start */
    }
  }, 2000)
}

/** Forgets what was kept across starts; for when the user logs out. */
export function forgetStored(keys: string[]): void {
  clearTimeout(storing)
  try {
    for (const key of [TEMPLATES_KEY, ...keys]) localStorage.removeItem(key)
  } catch {
    /* nothing kept, nothing to forget */
  }
}

export function installHooks(): void {
  reach('script')
  restoreTemplates()
  const original = window.fetch
  window.fetch = function (this: unknown, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const answer = original.apply(this as typeof globalThis, [input, init])
    try {
      const request = input instanceof Request ? input : null
      const url = new URL(request ? request.url : String(input), location.href)
      if (url.hostname.endsWith('spotify.com')) {
        const headers = headerObject(init?.headers ?? request?.headers)
        const body = typeof init?.body === 'string' ? init.body : null
        observe(url, headers, body, answer)
      }
    } catch {
      /* observing must never break the page */
    }
    return answer
  } as typeof fetch

  // The shared playback state is pushed over a websocket.
  const Original = window.WebSocket
  const Wrapped = function (url: string | URL, protocols?: string | string[]): WebSocket {
    const socket = protocols === undefined ? new Original(url) : new Original(url, protocols)
    socket.addEventListener('message', (event) => {
      if (typeof event.data !== 'string' || !/"cluster"|Connection-Id|"request"|social-connect/i.test(event.data)) return
      try {
        pushedMessage(JSON.parse(event.data)).catch(() => {})
      } catch {
        /* not JSON */
      }
    })
    return socket
  } as unknown as typeof WebSocket
  Wrapped.prototype = Original.prototype
  Object.assign(Wrapped, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 })
  window.WebSocket = Wrapped

  // Remember the media elements and the page's own transport handlers, for precise position and seeking.
  const play = HTMLMediaElement.prototype.play
  HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
    if (!session.mediaElements.has(this)) {
      session.mediaElements.add(this)
      // Play, pause and seeking happen on the element first; the shared state follows a moment later.
      for (const type of ['playing', 'pause', 'seeked']) this.addEventListener(type, () => listeners.media())
    }
    return play.apply(this)
  }
  if (navigator.mediaSession) {
    const set = navigator.mediaSession.setActionHandler.bind(navigator.mediaSession)
    navigator.mediaSession.setActionHandler = (action, handler) => {
      session.actionHandlers[action] = handler
      set(action, handler)
    }
  }
}

/**
 * The element playing the song. The page also plays short looping video clips and keeps elements of
 * earlier tracks around, so the one whose length matches the current track wins; among those, one that
 * is actually running.
 * @param durationMs length of the current track, if known
 */
export function songElement(durationMs?: number): HTMLMediaElement | null {
  let best: HTMLMediaElement | null = null
  let bestScore = -1
  for (const el of session.mediaElements) {
    if (!Number.isFinite(el.duration) || el.duration <= 0) continue
    const matches = durationMs ? Math.abs(el.duration * 1000 - durationMs) < 3000 : true
    if (durationMs && !matches) continue
    // Running beats paused; longer beats shorter (clips are short).
    const score = (el.paused ? 0 : 1e7) + el.duration
    if (score > bestScore) {
      best = el
      bestScore = score
    }
  }
  return best
}

/** Forgets media elements the page has dropped, so the set does not grow with every track. */
export function pruneElements(): void {
  for (const el of session.mediaElements) {
    if (!el.isConnected && el.paused && !el.currentSrc) session.mediaElements.delete(el)
  }
}

/** Makes Spotify's own page go to a route, as if the user had clicked a link. */
export function navigate(path: string): void {
  history.pushState({}, '', path)
  dispatchEvent(new PopStateEvent('popstate', { state: {} }))
}
