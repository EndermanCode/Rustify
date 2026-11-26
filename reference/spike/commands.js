// Command test: can we tell Spotify's own player what to do (play a given track, queue, seek, shuffle)?
// Uses only the internal player-command endpoint the page itself uses, with the page's own headers.
;(() => {
  if (window.top !== window || window.__reskinCommands) return
  window.__reskinCommands = true

  const started = Date.now()
  const seconds = () => Math.round((Date.now() - started) / 1000)
  const report = { type: 'commands', steps: [], samples: [], headerNames: [], notes: {} }
  const ID = /hobs_[0-9a-f]+|[0-9a-f]{32,}|\b[A-Za-z0-9]{22}\b/g
  const mask = (s) => String(s).replace(ID, '*')
  let spclient = null
  let device = null
  let headers = null
  let cluster = null
  let album = null // { uri, tracks: [uri] }
  let pageFrom = null
  let pageTo = null

  function sample(value, depth = 0) {
    if (Array.isArray(value)) return value.slice(0, 2).map((v) => sample(v, depth + 1))
    if (value && typeof value === 'object') {
      if (depth >= 7) return '{…}'
      const out = {}
      for (const k of Object.keys(value).slice(0, 30)) out[k] = sample(value[k], depth + 1)
      return out
    }
    return typeof value === 'string' ? mask(value).slice(0, 70) : value
  }
  function headerObject(h) {
    const out = {}
    if (!h) return out
    if (typeof h.forEach === 'function') h.forEach((v, k) => (out[k] = v))
    else if (Array.isArray(h)) for (const [k, v] of h) out[k] = v
    else Object.assign(out, h)
    return out
  }

  const origFetch = window.fetch
  window.fetch = function (input, init) {
    const isRequest = typeof input === 'object' && input !== null && 'url' in input
    const url = isRequest ? input.url : String(input)
    const result = origFetch.apply(this, arguments)
    try {
      const u = new URL(url, location.href)
      const method = (init?.method ?? (isRequest ? input.method : 'GET')).toUpperCase()
      if (/-spclient\.spotify\.com$/.test(u.hostname) && /connect-state/.test(u.pathname)) {
        spclient = u.origin
        const h = headerObject(init?.headers ?? (isRequest ? input.headers : null))
        if (Object.keys(h).some((k) => k.toLowerCase() === 'authorization')) {
          headers = h
          report.headerNames = Object.keys(h).map((k) => k.toLowerCase())
        }
        const m = /hobs_([0-9a-f]+)/.exec(u.pathname)
        if (m) device = m[1]
        const ft = /\/from\/([^/]+)\/to\/([^/?]+)/.exec(u.pathname)
        if (ft) {
          pageFrom = ft[1]
          pageTo = ft[2]
        }
        if (/player\/command|connect\/volume/.test(u.pathname) && typeof init?.body === 'string' && report.samples.length < 12) {
          report.samples.push({ t: seconds(), method, path: mask(u.pathname), body: sample(JSON.parse(init.body)) })
        }
        result.then(async (res) => {
          try {
            const json = await res.clone().json()
            if (json?.player_state) cluster = json
            else if (json?.cluster?.player_state) cluster = json.cluster
          } catch {}
        }, () => {})
      }
      if (u.pathname.includes('pathfinder') && typeof init?.body === 'string' && JSON.parse(init.body).operationName === 'getAlbum') {
        result.then(async (res) => {
          try {
            const a = (await res.clone().json()).data.albumUnion
            album = { uri: a.uri, tracks: a.tracksV2.items.map((i) => i.track.uri) }
          } catch {}
        }, () => {})
      }
    } catch {}
    return result
  }

  const OrigSocket = window.WebSocket
  window.WebSocket = function (url, protocols) {
    const socket = protocols === undefined ? new OrigSocket(url) : new OrigSocket(url, protocols)
    socket.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return
      try {
        const c = JSON.parse(event.data)?.payloads?.[0]?.cluster
        if (c?.player_state) cluster = c
      } catch {}
    })
    return socket
  }
  window.WebSocket.prototype = OrigSocket.prototype
  for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) window.WebSocket[k] = OrigSocket[k]

  async function command(body, path = 'player/command') {
    if (!spclient || !device || !headers) return 'nicht bereit'
    try {
      const from = pageFrom ?? device
      const to = TARGET === 'own' ? from : (cluster?.active_device_id ?? from)
      const res = await origFetch(`${spclient}/connect-state/v1/${path}/from/${from}/to/${to}`, {
        method: path === 'player/command' ? 'POST' : 'PUT',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(path === 'player/command' ? { command: { ...body, logging_params: { command_id: crypto.randomUUID().replace(/-/g, '') } } } : body)
      })
      return res.status
    } catch (e) {
      return 'Fehler: ' + e.message
    }
  }
  const ps = () => cluster?.player_state
  let TARGET = 'active'
  const ids = () => ({
    hobs: device?.length,
    from: pageFrom?.length,
    fromIsHobs: pageFrom === device,
    toIsFrom: pageTo === pageFrom,
    toIsActive: pageTo === cluster?.active_device_id,
    activeIsFrom: cluster?.active_device_id === pageFrom,
    activeIsHobs: cluster?.active_device_id === device,
    devices: Object.values(cluster?.devices ?? {}).map((d) => `${d.name}${d.device_id === cluster?.active_device_id ? ' (aktiv)' : ''}${d.device_id === device || d.device_id === pageFrom ? ' (wir)' : ''}`)
  })
  const position = () => {
    const s = ps()
    if (!s) return null
    return Math.round((Number(s.position_as_of_timestamp) + (s.is_playing && !s.is_paused ? Date.now() - Number(s.timestamp) : 0)) / 1000)
  }
  function navigate(path) {
    history.pushState({}, '', path)
    dispatchEvent(new PopStateEvent('popstate', { state: {} }))
  }
  const find = (json, kind) => new RegExp(`spotify:${kind}:[A-Za-z0-9]{22}`).exec(JSON.stringify(json))?.[0] ?? null

  const plan = [
    [9, 'album suchen', () => navigate('/search/daft%20punk%20discovery/albums')],
    [15, 'album öffnen', () => {
      const link = [...document.querySelectorAll('a[href*="/album/"]')][0]
      if (!link) return 'kein Album-Link'
      navigate(new URL(link.href).pathname)
    }],
    [22, 'album da', () => (album ? `${album.tracks.length} Titel` : 'getAlbum nicht gesehen')],
    [23, 'Seiten-Play klicken', () => {
      const b = document.querySelector('[data-testid="action-bar-row"] [data-testid="play-button"]') ?? document.querySelector('main [data-testid="play-button"]')
      b?.click()
      return !!b
    }],
    [28, 'geräte', () => ids()],
    [29, 'wiedergabe zu uns holen', async () => {
      const from = pageFrom ?? device
      if (cluster?.active_device_id === from) return 'schon aktiv'
      const res = await origFetch(`${spclient}/connect-state/v1/connect/transfer/from/${from}/to/${from}`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ transfer_options: { restore_paused: 'restore' } })
      })
      TARGET = 'own'
      return res.status
    }],
    [30, 'läuft Album?', () => ({ context: ps()?.context_uri === album?.uri, playing: ps()?.is_playing, ...ids() })],
    [31, 'shuffle an', () => command({ endpoint: 'set_options', shuffling_context: true })],
    [35, 'shuffle an?', () => ps()?.options?.shuffling_context],
    [36, 'shuffle aus', () => command({ endpoint: 'set_options', shuffling_context: false })],
    [40, 'shuffle aus?', () => ps()?.options?.shuffling_context],
    [41, 'queue anhängen', () => command({ endpoint: 'add_to_queue', track: { uri: album.tracks[4], metadata: { is_queued: 'true' }, provider: 'queue' } })],
    [45, 'in queue?', () => ({ first: ps()?.next_tracks?.[0]?.uri === album.tracks[4], provider: ps()?.next_tracks?.[0]?.provider })],
    [46, 'play titel 3', () => command({
      endpoint: 'play',
      context: { uri: album.uri, url: 'context://' + album.uri, metadata: {} },
      play_origin: { feature_identifier: 'album', feature_version: 'reskin', referrer_identifier: 'album' },
      options: { skip_to: { track_uri: album.tracks[2] }, player_options_override: {} }
    })],
    [52, 'titel 3 läuft?', () => ({ track: ps()?.track?.uri === album.tracks[2], context: ps()?.context_uri === album.uri, playing: ps()?.is_playing, pos: position() })],
    [53, 'spulen 60s', () => command({ endpoint: 'seek_to', value: 60000 })],
    [57, 'position', () => position()],
    [58, 'pause', () => command({ endpoint: 'pause' })],
    [61, 'pausiert?', () => ps()?.is_paused],
    [62, 'resume', () => command({ endpoint: 'resume' })],
    [65, 'läuft?', () => ps()?.is_paused === false],
    [66, 'weiter', () => command({ endpoint: 'skip_next' })],
    [70, 'nächster titel?', () => ({ changed: ps()?.track?.uri !== album.tracks[2], isQueued: ps()?.track?.uri === album.tracks[4] })],
    [71, 'zurück', () => command({ endpoint: 'skip_prev' })],
    [75, 'titel', () => album.tracks.indexOf(ps()?.track?.uri)],
    [76, 'lautstärke 30%', () => command({ volume: Math.round(0.3 * 65535) }, 'connect/volume')],
    [80, 'lautstärke?', () => cluster?.devices?.[device]?.volume ?? Object.values(cluster?.devices ?? {})[0]?.volume],
    [81, 'lautstärke 70%', () => command({ volume: Math.round(0.7 * 65535) }, 'connect/volume')],
    [84, 'einzeltitel ohne kontext', () => command({
      endpoint: 'play',
      context: { uri: album.tracks[0], url: 'context://' + album.tracks[0], metadata: {} },
      play_origin: { feature_identifier: 'search', feature_version: 'reskin', referrer_identifier: 'search' },
      options: { player_options_override: {} }
    })],
    [89, 'einzeltitel läuft?', () => ({ track: ps()?.track?.uri === album.tracks[0], playing: ps()?.is_playing })],
    [90, 'pause am ende', () => command({ endpoint: 'pause' })]
  ]
  let step = 0
  setInterval(async () => {
    const t = seconds()
    while (step < plan.length && t >= plan[step][0]) {
      const [, name, run] = plan[step++]
      let result
      try {
        result = await run()
      } catch (e) {
        result = 'Fehler: ' + e.message
      }
      report.steps.push({ t, name, result: result ?? 'ok' })
    }
    if (t % 5 === 0) {
      report.t = t
      report.notes = { spclient: !!spclient, device: !!device, headers: !!headers, clusterKeys: cluster ? Object.keys(cluster) : null, deviceKeys: cluster?.devices ? Object.keys(Object.values(cluster.devices)[0] ?? {}) : null }
      window.__TAURI__?.event?.emit?.('spike', report)?.catch?.(() => {})
    }
  }, 1000)
})()
