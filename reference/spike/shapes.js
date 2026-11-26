// Shape reconnaissance: drives Spotify's own page through search, library, playlist, album and artist
// and records the STRUCTURE of the answers (keys and types, ids masked), so our own UI can be built on them.
// It never calls Spotify's public Web API and only observes requests the page makes itself.
;(() => {
  if (window.top !== window || window.__reskinShapes) return
  window.__reskinShapes = true

  const started = Date.now()
  const seconds = () => Math.round((Date.now() - started) / 1000)
  const report = { type: 'shapes', ops: {}, routes: [], rest: {}, commands: [], cluster: null, steps: [], nav: null }
  const ID = /hobs_[0-9a-f]+|[0-9a-f]{32,}|\b[A-Za-z0-9]{22}\b/g
  const mask = (s) => String(s).replace(ID, '*')
  const found = { playlist: null, album: null, artist: null }
  let window_ = null // ops seen since the last navigation

  function shape(value, depth, key) {
    if (key === '__typename') return 'T:' + value
    if (Array.isArray(value)) return value.length ? [shape(value[0], depth + 1)] : []
    if (value && typeof value === 'object') {
      if (depth >= 9) return '{…}'
      const out = {}
      for (const k of Object.keys(value).slice(0, 40)) out[k] = shape(value[k], depth + 1, k)
      return out
    }
    return value === null ? 'null' : typeof value
  }
  // Like shape(), but keeps short primitive values (ids masked): used for small request bodies.
  function sample(value, depth = 0) {
    if (Array.isArray(value)) return value.slice(0, 2).map((v) => sample(v, depth + 1))
    if (value && typeof value === 'object') {
      if (depth >= 7) return '{…}'
      const out = {}
      for (const k of Object.keys(value).slice(0, 30)) out[k] = sample(value[k], depth + 1)
      return out
    }
    return typeof value === 'string' ? mask(value).slice(0, 60) : value
  }
  function firstUri(json, kind) {
    const m = new RegExp(`spotify:${kind}:[A-Za-z0-9]{22}`).exec(JSON.stringify(json))
    return m ? m[0] : null
  }

  const origFetch = window.fetch
  window.fetch = function (input, init) {
    const isRequest = typeof input === 'object' && input !== null && 'url' in input
    const url = isRequest ? input.url : String(input)
    const result = origFetch.apply(this, arguments)
    try {
      const u = new URL(url, location.href)
      const method = (init?.method ?? (isRequest ? input.method : 'GET')).toUpperCase()
      const body = typeof init?.body === 'string' ? init.body : null
      if (u.pathname.includes('pathfinder')) notePathfinder(body, result)
      else if (/color-lyrics|connect-state|\/queue|playlist\/v2|collection|metadata\/4\/(album|artist)/.test(u.pathname)) noteRest(u, method, body, result)
    } catch {}
    return result
  }

  function notePathfinder(body, result) {
    let parsed
    try {
      parsed = JSON.parse(body)
    } catch {
      return
    }
    const name = parsed.operationName ?? 'unbekannt'
    window_?.push(name)
    result.then(async (res) => {
      try {
        const json = await res.clone().json()
        for (const kind of Object.keys(found)) if (!found[kind]) found[kind] = name === 'libraryV3' || kind !== 'playlist' ? firstUri(json, kind) : null
        if (name === 'libraryV3' && !found.playlist) found.playlist = firstUri(json, 'playlist')
        // Keep the richest answer seen per operation.
        const text = JSON.stringify(shape(json.data, 0))
        const prev = report.ops[name]
        if (!prev || text.length > prev.size) report.ops[name] = { status: res.status, variables: sample(parsed.variables), size: text.length, data: JSON.parse(text) }
      } catch {}
    }, () => {})
  }

  function noteRest(u, method, body, result) {
    const path = mask(u.pathname)
    let parsed = null
    try {
      parsed = body ? JSON.parse(body) : null
    } catch {}
    if (/player\/command|connect\/volume|connect\/transfer/.test(u.pathname)) {
      if (report.commands.length < 30) report.commands.push({ t: seconds(), method, path, query: mask(u.search).slice(0, 80), body: sample(parsed) })
      return
    }
    result.then(async (res) => {
      try {
        const json = await res.clone().json()
        const key = method + ' ' + path.split('/').slice(0, 5).join('/')
        if (!report.rest[key]) report.rest[key] = { status: res.status, query: mask(u.search).slice(0, 120), request: sample(parsed), response: shape(json, 0) }
        const ps = json?.player_state ?? json?.cluster?.player_state
        if (ps) noteCluster(ps, 'http')
      } catch {}
    }, () => {})
  }

  function noteCluster(ps, source) {
    report.cluster = {
      source,
      shape: shape({ ...ps, next_tracks: undefined, prev_tracks: undefined }, 0),
      options: ps.options,
      index: ps.index,
      nextTrack: sample(ps.next_tracks?.[0]),
      nextCount: ps.next_tracks?.length ?? 0
    }
  }

  const OrigSocket = window.WebSocket
  window.WebSocket = function (url, protocols) {
    const socket = protocols === undefined ? new OrigSocket(url) : new OrigSocket(url, protocols)
    socket.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return
      try {
        const json = JSON.parse(event.data)
        const ps = json?.payloads?.[0]?.cluster?.player_state
        if (ps) noteCluster(ps, 'ws ' + mask(json.uri))
      } catch {}
    })
    return socket
  }
  window.WebSocket.prototype = OrigSocket.prototype
  for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) window.WebSocket[k] = OrigSocket[k]

  // ---------- driving the page ----------
  function navigate(path) {
    if (window_) report.routes.push({ path: mask(report.nav), ops: [...new Set(window_)] })
    window_ = []
    report.nav = path
    history.pushState({}, '', path)
    dispatchEvent(new PopStateEvent('popstate', { state: {} }))
  }
  const uriPath = (uri) => (uri ? '/' + uri.split(':').slice(1).join('/') : null)
  const click = (id) => {
    const el = document.querySelector(`[data-testid="${id}"]`)
    el?.click()
    return !!el
  }
  const plan = [
    [10, 'search', () => navigate('/search/daft%20punk')],
    [17, 'search tracks', () => navigate('/search/daft%20punk/tracks')],
    [23, 'liked songs', () => navigate('/collection/tracks')],
    [29, 'playlist', () => found.playlist && navigate(uriPath(found.playlist))],
    [36, 'album', () => found.album && navigate(uriPath(found.album))],
    [43, 'artist', () => found.artist && navigate(uriPath(found.artist))],
    [50, 'queue page', () => navigate('/queue')],
    [56, 'play', () => click('control-button-playpause')],
    [62, 'shuffle', () => click('control-button-shuffle')],
    [66, 'repeat', () => click('control-button-repeat')],
    [70, 'next', () => click('control-button-skip-forward')],
    [75, 'previous', () => click('control-button-skip-back')],
    [80, 'pause', () => click('control-button-playpause')],
    [84, 'done', () => navigate('/')]
  ]
  let step = 0
  setInterval(() => {
    const t = seconds()
    while (step < plan.length && t >= plan[step][0]) {
      const [, name, run] = plan[step++]
      let result
      try {
        result = run()
      } catch (e) {
        result = 'Fehler: ' + e.message
      }
      report.steps.push({ t, name, result: result ?? 'ok', at: location.pathname.split('/').slice(0, 3).join('/').replace(ID, '*') })
    }
    if (t % 10 === 0) {
      report.t = t
      report.testids = [...new Set([...document.querySelectorAll('[data-testid^="control-button"],[data-testid*="volume"],[data-testid*="playback"]')].map((e) => e.getAttribute('data-testid')))]
      window.__TAURI__?.event?.emit?.('spike', report)?.catch?.(() => {})
    }
  }, 1000)
})()
