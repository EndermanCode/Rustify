// Feasibility spike, injected into open.spotify.com before any page script runs.
// It answers three questions and reports only status codes, counts and timings:
//   1. Do Widevine licence requests succeed (songs play through instead of skipping)?
//   2. Can the page's own session be used to call Spotify's Web API?
//   3. Do events reach the app from this remote page?
// The session token never leaves this page.
;(() => {
  if (window.top !== window || window.__reskinSpike) return
  window.__reskinSpike = true

  const state = {
    ipc: 'noch nicht geprüft',
    hasToken: false,
    licences: [], // { status, at }
    tracks: [], // { title, startedAt, playedSeconds } – how long each track ran before it changed
    media: null,
    api: {},
    deviceId: null,
    deviceIdFromUrl: false,
    positionStateCalls: 0,
    positionState: null,
    elements: [],
    commands: [],
    recon: { ops: {}, headerNames: [], endpoints: {}, sockets: {}, commandShapes: {}, cluster: null, replay: {} }
  }
  let token = null
  const mediaEls = new Set()

  // ---------- reporting ----------
  function emit(payload) {
    const tauri = window.__TAURI__
    const internals = window.__TAURI_INTERNALS__
    try {
      if (tauri?.event?.emit) return tauri.event.emit('spike', payload).then(ok, fail)
      if (internals?.invoke) return internals.invoke('plugin:event|emit', { event: 'spike', payload }).then(ok, fail)
      state.ipc = 'kein Tauri-Objekt in der Seite'
    } catch (e) {
      fail(e)
    }
  }
  const ok = () => (state.ipc = 'ok')
  const fail = (e) => (state.ipc = 'Fehler: ' + (e?.message ?? e))
  const snapshot = () => ({ type: 'snapshot', at: new Date().toISOString(), url: location.host + location.pathname, ...state })

  // ---------- session capture ----------
  const isSpotify = (url) => {
    try {
      return /(^|\.)spotify\.com$/.test(new URL(url, location.href).hostname)
    } catch {
      return false
    }
  }
  function readAuth(headers) {
    if (!headers) return null
    if (typeof headers.get === 'function') return headers.get('authorization')
    if (Array.isArray(headers)) return headers.find(([k]) => String(k).toLowerCase() === 'authorization')?.[1] ?? null
    for (const k of Object.keys(headers)) if (k.toLowerCase() === 'authorization') return headers[k]
    return null
  }
  function noteAuth(url, value) {
    if (value && /^Bearer /i.test(value) && isSpotify(url)) {
      token = value
      state.hasToken = true
    }
  }
  function noteUrl(url) {
    const m = /devices\/hobs_([0-9a-f]{20,})/i.exec(url)
    if (m) {
      window.__reskinOwnDevice = m[1]
      state.deviceIdFromUrl = true
    }
  }
  function noteLicence(url, status) {
    if (!/licen[sc]e/i.test(url)) return
    state.licences.push({ status, at: new Date().toISOString() })
    if (state.licences.length > 40) state.licences.shift()
  }

  // ---------- reconnaissance: which internal endpoints does Spotify's own page use? ----------
  // Only names, shapes (keys) and status codes are reported, never values.
  const recon = state.recon
  const captured = {} // operation name -> last full request, kept in this page only, for replay
  const ID = /hobs_[0-9a-f]+|[0-9a-f]{32,}|[A-Za-z0-9]{22}/g
  function shape(value, depth = 0) {
    if (Array.isArray(value)) return value.length ? [shape(value[0], depth + 1)] : []
    if (value && typeof value === 'object') {
      if (depth >= 4) return '{…}'
      const out = {}
      for (const k of Object.keys(value).slice(0, 25)) out[k] = shape(value[k], depth + 1)
      return out
    }
    return typeof value
  }
  function headerObject(headers) {
    const out = {}
    if (!headers) return out
    if (typeof headers.forEach === 'function') headers.forEach((v, k) => (out[k] = v))
    else if (Array.isArray(headers)) for (const [k, v] of headers) out[k] = v
    else Object.assign(out, headers)
    return out
  }
  function noteCluster(json, source) {
    const ps = json?.cluster?.player_state ?? json?.payloads?.[0]?.cluster?.player_state ?? json?.player_state
    if (!ps) return
    recon.cluster = {
      source,
      keys: Object.keys(ps).slice(0, 40),
      trackKeys: ps.track ? Object.keys(ps.track) : null,
      trackMetadataKeys: ps.track?.metadata ? Object.keys(ps.track.metadata).slice(0, 30) : null,
      nextTracks: ps.next_tracks?.length ?? null,
      nextTrackMetadataKeys: ps.next_tracks?.[0]?.metadata ? Object.keys(ps.next_tracks[0].metadata).slice(0, 30) : null,
      hasPosition: 'position_as_of_timestamp' in ps,
      optionsKeys: ps.options ? Object.keys(ps.options) : null
    }
  }
  function noteRequest(url, method, headers, body, responsePromise) {
    let u
    try {
      u = new URL(url, location.href)
    } catch {
      return
    }
    if (!isSpotify(u.toString())) return
    const host = u.hostname.replace(/^[a-z0-9]+-spclient/, '*-spclient')
    const key = host + '/' + u.pathname.split('/').filter(Boolean).slice(0, 4).join('/').replace(ID, '*')
    if (Object.keys(recon.endpoints).length < 80 || recon.endpoints[key]) recon.endpoints[key] = (recon.endpoints[key] ?? 0) + 1

    let parsed = null
    if (typeof body === 'string') {
      try {
        parsed = JSON.parse(body)
      } catch {}
    }
    // GraphQL ("pathfinder"): remember each operation so it can be replayed with other variables.
    if (u.pathname.includes('pathfinder')) {
      const name = parsed?.operationName ?? u.searchParams.get('operationName') ?? 'unbekannt'
      const hasHash = !!(parsed?.extensions?.persistedQuery?.sha256Hash ?? u.searchParams.get('extensions'))
      captured[name] = { url: u.toString(), method, headers: headerObject(headers), body }
      for (const h of Object.keys(captured[name].headers)) {
        if (!recon.headerNames.includes(h.toLowerCase())) recon.headerNames.push(h.toLowerCase())
      }
      const op = (recon.ops[name] ??= { count: 0, method, hasHash, variableKeys: null, status: null })
      op.count++
      if (parsed?.variables) op.variableKeys = Object.keys(parsed.variables)
      responsePromise?.then(
        (res) => (op.status = res.status),
        () => (op.status = 'Netzwerkfehler')
      )
    }
    // Player commands and state.
    if (/connect-state|track-playback|player\/command/.test(u.pathname)) {
      if (parsed && Object.keys(recon.commandShapes).length < 12) recon.commandShapes[method + ' ' + key] = shape(parsed)
      responsePromise?.then(
        async (res) => {
          try {
            noteCluster(await res.clone().json(), 'http ' + key)
          } catch {}
        },
        () => {}
      )
    }
  }

  const origFetch = window.fetch
  window.fetch = function (input, init) {
    const isRequest = typeof input === 'object' && input !== null && 'url' in input
    const url = isRequest ? input.url : String(input)
    try {
      noteUrl(url)
      noteAuth(url, readAuth(init?.headers) ?? readAuth(input?.headers))
    } catch {}
    const result = origFetch.apply(this, arguments)
    result.then(
      (res) => noteLicence(url, res.status),
      () => noteLicence(url, 'Netzwerkfehler')
    )
    try {
      const method = (init?.method ?? (isRequest ? input.method : 'GET')).toUpperCase()
      const headers = init?.headers ?? (isRequest ? input.headers : null)
      if (typeof init?.body === 'string' || !isRequest) noteRequest(url, method, headers, init?.body, result)
      else {
        input
          .clone()
          .text()
          .then(
            (text) => noteRequest(url, method, headers, text, result),
            () => {}
          )
      }
    } catch {}
    return result
  }

  // The player state also arrives over a websocket ("dealer").
  const OrigSocket = window.WebSocket
  window.WebSocket = function (url, protocols) {
    const socket = protocols === undefined ? new OrigSocket(url) : new OrigSocket(url, protocols)
    try {
      const u = new URL(url)
      const key = u.hostname + u.pathname // the query carries the token and is deliberately dropped
      const entry = (recon.sockets[key] ??= { opened: 0, messages: 0, uris: [] })
      entry.opened++
      socket.addEventListener('message', (event) => {
        entry.messages++
        if (typeof event.data !== 'string') return
        try {
          const json = JSON.parse(event.data)
          const uri = String(json.uri ?? '').replace(ID, '*').slice(0, 80)
          if (uri && !entry.uris.includes(uri) && entry.uris.length < 20) entry.uris.push(uri)
          noteCluster(json, 'ws ' + uri)
        } catch {}
      })
    } catch {}
    return socket
  }
  window.WebSocket.prototype = OrigSocket.prototype
  for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) window.WebSocket[k] = OrigSocket[k]

  // Replays captured GraphQL operations from this page: unchanged, and with other variables.
  async function replay(name, mutate) {
    const req = captured[name]
    if (!req) return { status: 'nicht mitgeschnitten' }
    let { url, body } = req
    try {
      if (mutate) {
        if (typeof body === 'string') {
          const json = JSON.parse(body)
          mutate(json.variables)
          body = JSON.stringify(json)
        } else {
          const u = new URL(url)
          const vars = JSON.parse(u.searchParams.get('variables') ?? '{}')
          mutate(vars)
          u.searchParams.set('variables', JSON.stringify(vars))
          url = u.toString()
        }
      }
      const res = await origFetch(url, { method: req.method, headers: req.headers, body: req.method === 'GET' ? undefined : body })
      const json = await res.json().catch(() => null)
      return { status: res.status, dataShape: shape(json?.data, 2), fehler: json?.errors?.length ?? 0 }
    } catch (e) {
      return { status: 'Fehler: ' + e.message }
    }
  }
  async function probeInternal() {
    const out = {}
    const names = Object.keys(captured)
    const any = names.find((n) => /library|home|profile/i.test(n)) ?? names[0]
    if (any) out['unverändert:' + any] = await replay(any)
    if (captured.libraryV3) {
      out['andereVariablen:libraryV3'] = await replay('libraryV3', (v) => {
        v.limit = 20
      })
    }
    const search = names.find((n) => /^search/i.test(n))
    if (search) {
      out['andereSuche:' + search] = await replay(search, (v) => {
        if ('searchTerm' in v) v.searchTerm = 'pink floyd'
      })
    }
    const playlist = names.find((n) => /fetchPlaylist/i.test(n))
    if (playlist) out['unverändert:' + playlist] = await replay(playlist)
    recon.replay = out
  }

  const xhrOpen = XMLHttpRequest.prototype.open
  const xhrHeader = XMLHttpRequest.prototype.setRequestHeader
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__reskinUrl = String(url)
    noteUrl(this.__reskinUrl)
    this.addEventListener('loadend', () => noteLicence(this.__reskinUrl, this.status || 'Netzwerkfehler'))
    return xhrOpen.apply(this, arguments)
  }
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    try {
      if (String(name).toLowerCase() === 'authorization') noteAuth(this.__reskinUrl, value)
    } catch {}
    return xhrHeader.apply(this, arguments)
  }

  // ---------- playback observation ----------
  const origPlay = HTMLMediaElement.prototype.play
  HTMLMediaElement.prototype.play = function () {
    mediaEls.add(this)
    return origPlay.apply(this, arguments)
  }
  // The page also plays short looping "Canvas" clips; the song is the element with the longest duration.
  function mainElement() {
    let best = null
    for (const m of mediaEls) if (isFinite(m.duration) && (!best || m.duration > best.duration)) best = m
    return best
  }
  if (navigator.mediaSession?.setPositionState) {
    const origState = navigator.mediaSession.setPositionState.bind(navigator.mediaSession)
    navigator.mediaSession.setPositionState = (s) => {
      state.positionStateCalls++
      state.positionState = s ? { duration: Math.round(s.duration), position: Math.round(s.position), rate: s.playbackRate } : null
      return origState(s)
    }
  }

  let current = null
  function observe() {
    const meta = navigator.mediaSession?.metadata
    const title = meta ? `${meta.title} – ${meta.artist}` : null
    const mediaEl = mainElement()
    state.elements = [...mediaEls].map((m) => ({ tag: m.tagName, duration: isFinite(m.duration) ? Math.round(m.duration) : null, paused: m.paused, inDom: m.isConnected }))
    const position = mediaEl ? mediaEl.currentTime : null
    if (title && title !== current?.title) {
      if (current) state.tracks.push({ title: current.title, startedAt: current.startedAt, playedSeconds: Math.round(current.maxPosition) })
      if (state.tracks.length > 30) state.tracks.shift()
      current = { title, startedAt: new Date().toISOString(), maxPosition: 0 }
    }
    if (current && position !== null) current.maxPosition = Math.max(current.maxPosition, position)
    state.media = {
      title,
      artwork: meta?.artwork?.length ?? 0,
      playbackState: navigator.mediaSession?.playbackState ?? null,
      hasElement: !!mediaEl,
      paused: mediaEl?.paused ?? null,
      position: position === null ? null : Math.round(position),
      duration: mediaEl && isFinite(mediaEl.duration) ? Math.round(mediaEl.duration) : null,
      hidden: document.hidden
    }
  }

  // ---------- Web API probe ----------
  async function call(method, path, body) {
    const res = await origFetch('https://api.spotify.com/v1' + path, {
      method,
      headers: { Authorization: token, ...(body && { 'Content-Type': 'application/json' }) },
      body: body ? JSON.stringify(body) : undefined
    })
    let json = null
    try {
      json = await res.json()
    } catch {}
    return { status: res.status, json }
  }

  async function probeApi() {
    if (!token) return (state.api = { fehler: 'noch keine Sitzung erkannt – erst einloggen' })
    const out = {}
    const run = async (name, method, path, pick) => {
      try {
        const { status, json } = await call(method, path)
        out[name] = { status, ...(status < 300 && json && pick ? pick(json) : {}) }
        return json
      } catch (e) {
        out[name] = { status: 'Fehler: ' + e.message }
      }
    }
    await run('profil', 'GET', '/me', (j) => ({ product: j.product ?? 'unbekannt' }))
    await run('suche', 'GET', '/search?q=daft%20punk&type=track,artist,album,playlist&limit=5', (j) => ({
      tracks: j.tracks?.items?.length ?? 0,
      artists: j.artists?.items?.length ?? 0,
      albums: j.albums?.items?.length ?? 0,
      playlists: j.playlists?.items?.length ?? 0
    }))
    const lists = await run('playlists', 'GET', '/me/playlists?limit=5', (j) => ({ anzahl: j.items?.length ?? 0, gesamt: j.total ?? null }))
    const firstList = lists?.items?.[0]?.id
    if (firstList) {
      await run('playlistTracks', 'GET', `/playlists/${firstList}/tracks?limit=5`, (j) => ({ anzahl: j.items?.length ?? 0 }))
      await run('playlistItems', 'GET', `/playlists/${firstList}/items?limit=5`, (j) => ({ anzahl: j.items?.length ?? 0 }))
    }
    await run('lieblingssongs', 'GET', '/me/tracks?limit=5', (j) => ({ anzahl: j.items?.length ?? 0, gesamt: j.total ?? null }))
    await run('queue', 'GET', '/me/player/queue', (j) => ({ anzahl: j.queue?.length ?? 0 }))
    await run('player', 'GET', '/me/player', (j) => ({ device: j.device?.name ?? null, laeuft: j.is_playing }))
    const devices = await run('geraete', 'GET', '/me/player/devices', (j) => ({
      liste: (j.devices ?? []).map((d) => ({ name: d.name, type: d.type, aktiv: d.is_active }))
    }))
    const list = devices?.devices ?? []
    const web = list.find((d) => d.id === window.__reskinOwnDevice) ?? list.find((d) => /web player/i.test(d.name))
    state.deviceId = web ? (web.id === window.__reskinOwnDevice ? 'gefunden (eigene ID stimmt)' : 'gefunden (über Namen)') : 'nicht gefunden'
    window.__reskinWebDevice = web?.id ?? window.__reskinOwnDevice ?? null
    state.api = out
  }

  async function probePlay() {
    if (!token) return
    try {
      const search = await call('GET', '/search?q=daft%20punk%20get%20lucky&type=track&limit=1')
      const uri = search.json?.tracks?.items?.[0]?.uri
      const device = window.__reskinWebDevice ? `?device_id=${window.__reskinWebDevice}` : ''
      const res = await call('PUT', '/me/player/play' + device, { uris: [uri] })
      state.api.playBefehl = { status: res.status, mitGeraet: !!window.__reskinWebDevice }
      const second = await call('GET', '/search?q=daft%20punk%20instant%20crush&type=track&limit=1')
      const uri2 = second.json?.tracks?.items?.[0]?.uri
      const add = await call('POST', `/me/player/queue?uri=${encodeURIComponent(uri2)}`)
      state.api.queueAnhaengen = { status: add.status }
    } catch (e) {
      state.api.playBefehl = { status: 'Fehler: ' + e.message }
    }
  }

  // ---------- on-page panel (DOM API only; the page may enforce Trusted Types) ----------
  function el(tag, style, text) {
    const node = document.createElement(tag)
    Object.assign(node.style, style)
    if (text) node.textContent = text
    return node
  }
  function buildPanel() {
    const box = el('div', {
      position: 'fixed', right: '12px', bottom: '100px', zIndex: '2147483647', width: '340px', maxHeight: '60vh', overflow: 'auto',
      padding: '10px 12px', borderRadius: '12px', background: 'rgba(10,10,16,.92)', color: '#fff',
      font: '12px/1.45 Segoe UI, system-ui, sans-serif', boxShadow: '0 8px 30px rgba(0,0,0,.5)', border: '1px solid rgba(255,255,255,.18)'
    })
    const head = el('div', { fontWeight: '700', marginBottom: '6px' }, 'Reskin-Machbarkeitstest')
    const body = el('pre', { margin: '0', whiteSpace: 'pre-wrap', font: 'inherit' })
    const row = el('div', { display: 'flex', gap: '6px', marginTop: '8px' })
    const button = (label, fn) => {
      const b = el('button', { flex: '1', padding: '6px', borderRadius: '8px', border: '0', background: '#1ed760', color: '#000', fontWeight: '700', cursor: 'pointer' }, label)
      b.addEventListener('click', async () => {
        b.disabled = true
        await fn()
        b.disabled = false
        render()
      })
      return b
    }
    row.append(button('1. Daten testen', probeApi), button('2. Play-Befehl testen', probePlay))
    box.append(head, body, row)

    function render() {
      const lic = state.licences
      const okCount = lic.filter((l) => l.status === 200).length
      const lines = [
        `App-Verbindung: ${state.ipc}`,
        `Sitzung erkannt: ${state.hasToken ? 'ja' : 'nein'}`,
        `Lizenz-Anfragen: ${lic.length} (davon ok: ${okCount})` + (lic.length ? ` · letzte: ${lic.at(-1).status}` : ''),
        `Titel: ${state.media?.title ?? '–'}`,
        `Position: ${state.media?.position ?? '–'} / ${state.media?.duration ?? '–'} s · ${state.media?.paused === false ? 'spielt' : 'steht'}`,
        `Gewechselte Titel: ${state.tracks.map((t) => t.playedSeconds + ' s').join(', ') || '–'}`
      ]
      for (const [name, value] of Object.entries(state.api)) lines.push(`${name}: ${JSON.stringify(value)}`)
      body.textContent = lines.join('\n')
    }
    ;(document.body ?? document.documentElement).append(box)
    return render
  }

  // Commands from the app's own window; proves the app -> engine direction.
  let listening = false
  function listenForCommands() {
    const listen = window.__TAURI__?.event?.listen
    if (listening || !listen) return
    listening = true
    listen('spike-cmd', async (event) => {
      const cmd = event.payload?.cmd
      state.commands.push(cmd)
      if (cmd === 'probe') await probeApi()
      if (cmd === 'internal') await probeInternal()
      if (cmd === 'play') await probePlay()
      if (cmd === 'toggle') mainElement()?.[mainElement().paused ? 'play' : 'pause']()
      emit(snapshot())
    }).catch(() => (listening = false))
  }

  let render = null
  let ticks = 0
  setInterval(() => {
    observe()
    listenForCommands()
    if (!render && document.body) render = buildPanel()
    render?.()
    // Report every 5 s; the first report also verifies the event channel.
    // Re-test the internal data route every 30 s, as more operations get captured while browsing.
    if (ticks % 30 === 29) probeInternal()
    if (ticks++ % 5 === 0) emit(snapshot())
  }, 1000)
})()
