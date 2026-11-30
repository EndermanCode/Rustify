import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { engine } from '../platform/engine'
import { rememberedLibrary } from './cache'
import { Background } from './components/Background'
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, GearIcon, LibraryIcon, MiniPlayerIcon, NoteIcon, SearchIcon, WarningIcon } from './components/icons'
import { Thumb } from './components/lists'
import { MenuProvider } from './components/Menu'
import { Settings } from './components/Settings'
import { TitleBar } from './components/TitleBar'
import { TransportBar } from './components/TransportBar'
import { REDUCED_MOTION } from './motion'
import { NavContext, routeForUri, sameRoute, type Nav, type Route } from './nav'
import { PlayerProvider, useEngineData, usePlayer, usePosition } from './player'
import { usePresence } from './presence'
import { freshLogin } from './session'
import { getSettings, useSettings } from './settings'
import { cue, setPalette, setScene } from './stage/show'
import { setListening } from './stage/signal'
import { applyAccent, paletteOf } from './theme/accent'
import { ArtistView, LibraryView, ListView, SearchView } from './views/Browse'
import { MiniPlayer } from './views/MiniPlayer'
import { NowPlaying } from './views/NowPlaying'
import { SidePanel } from './views/SidePanel'

function Login({ waiting }: { waiting: boolean }) {
  // If Spotify takes unusually long, offer its window so the user can see what is going on there.
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!waiting) return setSlow(false)
    const t = setTimeout(() => setSlow(true), 12_000)
    return () => clearTimeout(t)
  }, [waiting])

  return (
    <main className="setup">
      <section className="setup-card material-thick">
        <span className="setup-mark">
          <NoteIcon size={30} />
        </span>
        {waiting ? (
          <>
            <h1>Verbinde mit Spotify …</h1>
            <p>{slow ? 'Das dauert länger als üblich. Im Spotify-Fenster siehst du, woran es hängt.' : 'Einen Moment, der Player startet.'}</p>
            {slow ? (
              <button type="button" className="primary" onClick={() => void engine.showLogin(true)}>
                Spotify-Fenster zeigen
              </button>
            ) : (
              <span className="spinner is-large" role="status" aria-label="Lädt" />
            )}
          </>
        ) : (
          <>
            <h1>Bei Spotify anmelden</h1>
            <p>Die Anmeldung läuft in einem eigenen Fenster direkt auf Spotifys Seite. Dein Passwort sieht nur Spotify; danach schließt sich das Fenster von selbst.</p>
            <button type="button" className="primary" onClick={() => void engine.showLogin(true)}>
              Anmeldefenster öffnen
            </button>
          </>
        )}
      </section>
    </main>
  )
}

function Sidebar({ nav, onNowPlaying, hasTrack }: { nav: Nav; onNowPlaying(): void; hasTrack: boolean }) {
  const { library } = usePlayer()
  const { route } = nav

  return (
    <nav className="sidebar material-thick" aria-label="Navigation">
      <button type="button" className={`nav-item${route.view === 'search' ? ' is-current' : ''}`} onClick={() => nav.go({ view: 'search' })}>
        <SearchIcon size={18} /> Suche
      </button>
      <button type="button" className={`nav-item${route.view === 'library' ? ' is-current' : ''}`} onClick={() => nav.go({ view: 'library' })}>
        <LibraryIcon size={18} /> Bibliothek
      </button>
      {hasTrack && (
        <button type="button" className="nav-item" onClick={onNowPlaying}>
          <NoteIcon size={18} /> Now Playing
        </button>
      )}
      <h2>Sammlung</h2>
      <ul className="sidebar-list">
        {library.status === 'ready' &&
          library.data.map((item) => (
            <li key={item.uri}>
              <button type="button" className={`sidebar-row${'uri' in route && route.uri === item.uri ? ' is-current' : ''}`} onClick={() => nav.open(item.uri)}>
                <Thumb src={item.image} round={item.kind === 'artist'} size={36} />
                <span className="row-text">
                  <span className="row-title">{item.name}</span>
                  <span className="row-sub">{item.subtitle}</span>
                </span>
              </button>
            </li>
          ))}
        {library.status === 'error' && <li className="sidebar-note">Die Sammlung konnte nicht geladen werden.</li>}
      </ul>
    </nav>
  )
}

type Direction = 'forward' | 'back'

function useHistory(startUri: string | null): Nav & { back(): void; forward(): void; canBack: boolean; canForward: boolean; direction: Direction } {
  // The direction of the last step decides from which side the next view arrives.
  const [history, setHistory] = useState<{ stack: Route[]; index: number; direction: Direction }>(() => {
    const start = startUri === 'search' ? ({ view: 'search' } as const) : startUri ? routeForUri(startUri) : null
    return start ? { stack: [{ view: 'library' }, start], index: 1, direction: 'forward' } : { stack: [{ view: 'library' }], index: 0, direction: 'forward' }
  })
  const go = useCallback((route: Route) => {
    setHistory((h) => (sameRoute(h.stack[h.index], route) ? h : { stack: [...h.stack.slice(0, h.index + 1), route], index: h.index + 1, direction: 'forward' }))
  }, [])
  const open = useCallback(
    (uri: string) => {
      const route = routeForUri(uri)
      if (route) go(route)
    },
    [go]
  )
  const back = useCallback(() => setHistory((h) => ({ ...h, index: Math.max(0, h.index - 1), direction: 'back' })), [])
  const forward = useCallback(() => setHistory((h) => ({ ...h, index: Math.min(h.stack.length - 1, h.index + 1), direction: 'forward' })), [])
  return { route: history.stack[history.index], direction: history.direction, go, open, back, forward, canBack: history.index > 0, canForward: history.index < history.stack.length - 1 }
}

const routeKey = (route: Route): string => route.view + ('uri' in route ? route.uri : '')

/** Switches for looking at a particular state in the browser preview, e.g. `?browse`. */
const PREVIEW = new URLSearchParams(location.search)

const UPDATE_FIRST_CHECK_MS = 8000
const UPDATE_CHECK_EVERY_MS = 6 * 60 * 60 * 1000

/** Looks for a newer version of the app shortly after the start and then a few times a day. */
function useUpdate(): { version: string | null; installing: boolean; install(): void; later(): void } {
  const { notify } = usePlayer()
  const [version, setVersion] = useState<string | null>(null)
  const [installing, setInstalling] = useState(false)
  // "Later" holds until the app is started the next time.
  const [dismissed, setDismissed] = useState(false)
  const dev = useSettings().updateChannel === 'dev'
  const started = useRef(false)

  useEffect(() => {
    let stale = false
    // Not being able to look is nothing the user needs to hear about.
    const check = (): void => void engine.shell.checkUpdate(dev).then((found) => !stale && setVersion(found), () => {})
    // The start has more urgent things to do; a change of the channel is answered at once.
    const first = setTimeout(check, started.current ? 0 : UPDATE_FIRST_CHECK_MS)
    started.current = true
    const again = setInterval(check, UPDATE_CHECK_EVERY_MS)
    return () => {
      stale = true
      clearTimeout(first)
      clearInterval(again)
    }
  }, [dev])

  return {
    version: dismissed ? null : version,
    installing,
    install() {
      if (!version || installing) return
      setInstalling(true)
      // On success the app quits, so only a failure ever comes back.
      engine.shell.installUpdate(version).catch(() => {
        setInstalling(false)
        notify('Das Update konnte nicht installiert werden. Versuche es später noch einmal.')
      })
    },
    later: () => setDismissed(true)
  }
}

function Shell() {
  const { status, state, run, toggle, toast } = usePlayer()
  const update = useUpdate()
  const settings = useSettings()
  const position = usePosition(state)
  const history = useHistory(PREVIEW.get('open'))
  const [nowPlaying, setNowPlaying] = useState(!PREVIEW.has('browse'))
  const [settingsOpen, setSettingsOpen] = useState(PREVIEW.has('settings'))
  const [mini, setMiniState] = useState(PREVIEW.has('mini'))
  const track = state?.track ?? null
  // Until Spotify has said who is there, someone who was logged in last time is taken to still be:
  // the app opens straight into their library instead of a waiting screen.
  const loggedIn = status.loggedIn ?? rememberedLibrary !== null
  const sheetOpen = nowPlaying && track !== null && loggedIn
  // Both leave the way they came, so they stay mounted for the length of their exit.
  const settingsPanel = usePresence(settingsOpen ? true : null, 280)
  const shownToast = usePresence(toast, 220)

  const { go: historyGo, open: historyOpen, route } = history
  // Going anywhere in the browser part brings it to the front.
  const nav = useMemo<Nav>(
    () => ({
      route,
      go(next) {
        historyGo(next)
        setNowPlaying(false)
      },
      open(uri) {
        historyOpen(uri)
        setNowPlaying(false)
      }
    }),
    [route, historyGo, historyOpen]
  )

  const setMini = useCallback((on: boolean) => {
    setMiniState(on)
    setSettingsOpen(false)
    void engine.shell.miniPlayer(on).catch(() => setMiniState(false))
  }, [])

  // Spotify's own window is only needed while logged out.
  useEffect(() => {
    if (status.loggedIn !== null) void engine.showLogin(!status.loggedIn)
  }, [status.loggedIn])

  useEffect(() => {
    void engine.shell.setCloseToTray(getSettings().closeToTray)
  }, [])

  // The layout makes room for the panel only while there is something to show in it.
  const sidePanel = track !== null && loggedIn && !mini && settings.sidePanel !== 'off' ? settings.sidePanel : null
  useEffect(() => {
    if (sidePanel) document.documentElement.dataset.panel = sidePanel
    else delete document.documentElement.dataset.panel
  }, [sidePanel])

  // The track's looping video clip, where it has one. Someone who asked for less motion keeps the still
  // cover, and a clip that will not play is given up on.
  const wantsClip = settings.showClip && loggedIn && !mini && !REDUCED_MOTION.matches
  const clipAnswer = useEngineData(wantsClip && track && !state?.djSpeaking ? `clip:${track.uri}` : null, (api) => api.clip(track!.uri))
  const [brokenClip, setBrokenClip] = useState<string | null>(null)
  const clipUrl = wantsClip && track && !state?.djSpeaking && clipAnswer.status === 'ready' ? clipAnswer.data : null
  const clip = clipUrl !== brokenClip ? clipUrl : null

  // The cover's colours: the main one tints the interface, if wanted; all of them light the stage.
  const cover = track?.cover ?? null
  useEffect(() => {
    let stale = false
    if (!cover) {
      applyAccent(null)
      setPalette([])
      return
    }
    void paletteOf(cover).then((palette) => {
      if (stale) return
      applyAccent(settings.accentFromCover ? (palette?.[0] ?? null) : null)
      setPalette(palette ?? [])
    })
    return () => {
      stale = true
    }
  }, [cover, settings.accentFromCover])

  // What the lights go by. Someone who asked for less motion gets them standing still.
  const show = REDUCED_MOTION.matches ? 'off' : settings.lightShow
  const playing = state?.isPlaying ?? false
  const speaking = state?.djSpeaking ?? false
  useEffect(() => setScene({ playing, speaking, show }), [playing, speaking, show])
  // Only music playing on this computer can be heard; what a phone plays cannot.
  const audible = playing && (state?.activeHere ?? false) && show !== 'off'
  useEffect(() => setListening(audible), [audible])
  const trackUri = track?.uri
  useEffect(() => cue(), [trackUri])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target instanceof HTMLElement ? e.target : null
      const typing = !!target?.closest('input, textarea')
      const ctrl = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      const done = (): void => e.preventDefault()

      if (e.key === 'Escape') {
        if (settingsOpen) setSettingsOpen(false)
        else if (sheetOpen) setNowPlaying(false)
        return
      }
      if (!loggedIn) return
      if (ctrl && key === 'k') return done(), nav.go({ view: 'search' })
      if (ctrl && key === 'l') return done(), setNowPlaying((v) => !v)
      if (ctrl && key === 'm') return done(), setMini(!mini)
      if (ctrl && key === ',') return done(), setSettingsOpen((v) => !v)
      if (e.altKey && e.key === 'ArrowLeft') return done(), history.back()
      if (e.altKey && e.key === 'ArrowRight') return done(), history.forward()
      if (typing || !state?.track) return

      if (ctrl && e.key === 'ArrowRight') return done(), run((api) => api.next())
      if (ctrl && e.key === 'ArrowLeft') return done(), run((api) => api.previous())
      if (ctrl && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && state.volume !== null) {
        const volume = Math.min(1, Math.max(0, state.volume + (e.key === 'ArrowUp' ? 0.05 : -0.05)))
        return done(), run((api) => api.setVolume(volume))
      }
      if (ctrl || e.altKey) return
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const to = Math.min(Math.max(position + (e.key === 'ArrowRight' ? 5000 : -5000), 0), state.track.durationMs)
        return done(), run((api) => api.seek(to))
      }
      if (key === 'm' && state.volume !== null) return run((api) => api.setVolume(state.volume === 0 ? 0.6 : 0))
      if (e.code === 'Space' && !target?.closest('button, [role=slider], [role=switch], [role=radio]')) return done(), toggle()
    }
    // The side buttons of a mouse go back and forward, as in a browser.
    const onMouse = (e: MouseEvent): void => {
      if (e.button === 3) history.back()
      else if (e.button === 4) history.forward()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mouseup', onMouse)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mouseup', onMouse)
    }
  })

  const background = <Background cover={cover} image={settings.background} />

  if (mini) {
    return (
      <>
        {background}
        <MiniPlayer state={state} position={position} onRestore={() => setMini(false)} />
      </>
    )
  }

  if (!loggedIn) {
    return (
      <>
        {background}
        <TitleBar />
        <Login waiting={status.loggedIn === null} />
      </>
    )
  }

  return (
    <NavContext.Provider value={nav}>
      {background}
      <TitleBar
        left={
          sheetOpen ? (
            <button type="button" className="icon-btn is-small" aria-label="Now Playing schließen" title="Zu Bibliothek und Suche (Esc)" onClick={() => setNowPlaying(false)}>
              <ChevronDownIcon size={18} />
            </button>
          ) : (
            <>
              <button type="button" className="icon-btn is-small" aria-label="Zurück" disabled={!history.canBack} onClick={history.back}>
                <ChevronLeftIcon size={18} />
              </button>
              <button type="button" className="icon-btn is-small" aria-label="Vor" disabled={!history.canForward} onClick={history.forward}>
                <ChevronRightIcon size={18} />
              </button>
            </>
          )
        }
        right={
          <>
            <button type="button" className="icon-btn is-small" aria-label="Mini-Player" title="Mini-Player (Strg + M)" onClick={() => setMini(true)}>
              <MiniPlayerIcon size={18} />
            </button>
            <button type="button" className="icon-btn is-small" aria-label="Einstellungen" title="Einstellungen (Strg + ,)" onClick={() => setSettingsOpen(true)}>
              <GearIcon size={18} />
            </button>
          </>
        }
      />

      <div className="shell" inert={sheetOpen}>
        <Sidebar nav={nav} hasTrack={track !== null} onNowPlaying={() => setNowPlaying(true)} />
        <div className="content" key={routeKey(route)} data-direction={history.direction}>
          {route.view === 'search' && <SearchView />}
          {route.view === 'library' && <LibraryView />}
          {route.view === 'list' && <ListView uri={route.uri} />}
          {route.view === 'artist' && <ArtistView uri={route.uri} />}
        </div>
        {sidePanel && state && <SidePanel kind={sidePanel} state={state} position={position} />}
      </div>

      {state && track && <NowPlaying open={sheetOpen} onClose={() => setNowPlaying(false)} state={state} position={position} clip={clip} onClipFail={() => setBrokenClip(clipUrl)} />}

      <div className="dock">
        {shownToast.value && (
          <div
            key={shownToast.value.id}
            className={`toast material-thick${shownToast.value.kind === 'error' ? ' is-error' : ''}`}
            role={shownToast.value.kind === 'error' ? 'alert' : 'status'}
            data-state={shownToast.closing ? 'closing' : 'open'}
          >
            {shownToast.value.text}
          </div>
        )}
        {status.blocked && (
          <div className="alert material-thick" role="alert">
            <WarningIcon size={22} />
            <div>
              <strong>Spotify verweigert gerade die Wiedergabe</strong>
              <p>Titel würden nach wenigen Sekunden überspringen, deshalb wurde pausiert. Eine neue Anmeldung behebt das in der Regel.</p>
            </div>
            <button type="button" className="primary" onClick={() => void freshLogin()}>
              Neu anmelden
            </button>
          </div>
        )}
        {update.version && (
          <div className="alert is-update material-thick" role="status">
            <div>
              <strong>Rustify {update.version} ist da</strong>
              <p>{update.installing ? 'Das Update wird geladen. Die App startet gleich neu …' : 'Jetzt aktualisieren? Die App installiert das Update selbst und startet danach neu.'}</p>
            </div>
            {update.installing ? (
              <span className="spinner" />
            ) : (
              <>
                <button type="button" className="pill-btn" onClick={update.later}>
                  Später
                </button>
                <button type="button" className="primary" onClick={update.install}>
                  Aktualisieren
                </button>
              </>
            )}
          </div>
        )}
        {state && track && <TransportBar state={state} position={position} onExpand={() => setNowPlaying((v) => !v)} />}
      </div>

      {settingsPanel.value && <Settings closing={settingsPanel.closing} onClose={() => setSettingsOpen(false)} />}
    </NavContext.Provider>
  )
}

export default function App() {
  return (
    <PlayerProvider>
      <MenuProvider>
        <Shell />
      </MenuProvider>
    </PlayerProvider>
  )
}
