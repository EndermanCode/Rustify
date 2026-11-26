// Passive observer + auto-driver for the skipping investigation.
// It patches nothing in the page: it only reads the DOM and media session and clicks Spotify's own buttons.
;(() => {
  if (window.top !== window || window.__reskinPassive) return
  window.__reskinPassive = true
  const VARIANT = '__VARIANT__'
  // Variant P only observes; the others also press play and next on their own.
  const AUTO = ['A', 'B', 'D', 'R', 'H'].includes(VARIANT)
  const started = Date.now()
  const seconds = () => Math.round((Date.now() - started) / 1000)
  const log = { type: 'auto', variant: VARIANT, startedAt: new Date().toISOString(), events: [], changes: [], licences: [], env: {} }
  let current = null
  let commandedAt = -100

  const emit = (payload) => window.__TAURI__?.event?.emit?.('spike', payload)?.catch?.(() => {})
  const text = (id) => document.querySelector(`[data-testid="${id}"]`)?.textContent ?? null
  const click = (id) => {
    const button = document.querySelector(`[data-testid="${id}"]`)
    if (!button) return false
    commandedAt = seconds()
    button.click()
    return true
  }
  const toSeconds = (label) => {
    const parts = String(label ?? '').split(':').map(Number)
    return parts.length === 2 && parts.every(Number.isFinite) ? parts[0] * 60 + parts[1] : null
  }

  // Licence results, as far as the browser exposes them without touching fetch.
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (/licen[sc]e/i.test(e.name)) log.licences.push({ t: seconds(), path: new URL(e.name).pathname.split('/').slice(1, 5).join('/'), status: e.responseStatus ?? null })
      }
    }).observe({ type: 'resource', buffered: true })
  } catch {}

  // Which browser identity and DRM systems does Spotify see here?
  log.env.brands = (navigator.userAgentData?.brands ?? []).map((b) => `${b.brand} ${b.version}`)
  for (const [name, system] of [['widevine', 'com.widevine.alpha'], ['playready', 'com.microsoft.playready.recommendation']]) {
    navigator
      .requestMediaKeySystemAccess(system, [{ initDataTypes: ['cenc'], audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }] }])
      .then(
        () => (log.env[name] = 'verfügbar'),
        () => (log.env[name] = 'fehlt')
      )
  }

  let step = 0
  setInterval(() => {
    const t = seconds()
    const meta = navigator.mediaSession?.metadata
    const title = meta ? `${meta.title} – ${meta.artist}` : null
    const position = toSeconds(text('playback-position'))

    if (title && title !== current?.title) {
      if (current) {
        // A change within 4 s of our own click is ours; anything else is Spotify skipping on its own.
        log.changes.push({ t, played: current.maxPosition, commanded: t - commandedAt <= 4, from: current.title.slice(0, 40) })
      }
      current = { title, maxPosition: 0 }
    }
    if (current && position !== null) current.maxPosition = Math.max(current.maxPosition, position)

    // Script: start playback, listen for 60 s, press "next" once, listen for 25 s more.
    if (!AUTO) {
      // observe only
    } else if (step === 0 && t >= 15) {
      step = 1
      const playing = navigator.mediaSession?.playbackState === 'playing'
      log.events.push({ t, action: playing ? 'already playing' : click('control-button-playpause') ? 'clicked play' : 'play button missing' })
    } else if (step === 1 && t >= 78) {
      step = 2
      log.events.push({ t, action: click('control-button-skip-forward') ? 'clicked next' : 'next button missing' })
    }

    if (t % 5 === 0) {
      emit({
        ...log,
        t,
        title: title?.slice(0, 40) ?? null,
        position,
        playbackState: navigator.mediaSession?.playbackState ?? null,
        loggedIn: !document.querySelector('[data-testid="login-button"]')
      })
    }
  }, 1000)
})()
