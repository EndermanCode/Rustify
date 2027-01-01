import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { engine } from '../platform/engine'
import { rememberedLibrary } from './cache'
import { Background } from './components/Background'
import { JamPanel } from './components/JamPanel'
import { lookForJam } from './jam'
import { FOCUS_LIST_SEARCH, FOCUS_SEARCH, inFilter, LIBRARY_FILTERS, setLibraryFilter, setSearchText, useLibraryFilter, useSearchText } from './browse'
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon, GearIcon, LibraryIcon, LyricsIcon, MiniPlayerIcon, NoteIcon, SearchIcon, WarningIcon } from './components/icons'
import type { Entity } from '../core/protocol'
import { smallArt, Thumb } from './components/lists'
import { Segmented } from './components/Segmented'
import { MenuProvider } from './components/Menu'
import { aheadOnHover } from './data'
import { Settings } from './components/Settings'
import { TitleBar } from './components/TitleBar'
import { TransportBar } from './components/TransportBar'
import { REDUCED_MOTION } from './motion'
import { NavContext, RouteContext, routeForUri, sameRoute, useNav, useRoute, type Nav, type Route } from './nav'
import { PlayerProvider, changeVolume, playerNow, run, seekBy, toggle, toggleMute, useEngineData, usePlayback, usePlayerValue, useTrack } from './player'
import { fail, notify } from './playerStore'
import { usePresence } from './presence'
import { freshLogin, reasonOf, switchEngine, useNativeEngine } from './session'
import { getSettings, updateSettings, useSettings } from './settings'
import { applyAccent, paletteOf } from './theme/accent'
import { useUpdate } from './update'
import { ArtistView, LibraryView, ListView, SearchView } from './views/Browse'
import { MiniPlayer } from './views/MiniPlayer'
import { NowPlaying } from './views/NowPlaying'
import { SidePanel } from './views/SidePanel'

/** Goes over to the other engine, for when the one at work does not get anywhere. The app starts anew for it. */
function OtherEngine({ native }: { native: boolean }) {
  const [restarting, setRestarting] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const change = (): void => {
    setRestarting(true)
    switchEngine(native ? 'web' : 'native').catch((err: unknown) => {
      setRestarting(false)
      setFailure(reasonOf(err))
    })
  }
  return (
    <>
      {failure && <SetupProblem text={`Die Engine konnte nicht gewechselt werden: ${failure}`} />}
      <button type="button" className="setup-other" disabled={restarting} onClick={change}>
        {restarting ? 'Die App startet neu …' : native ? 'Klappt nicht? Stattdessen Spotifys Web-Player verwenden' : 'Klappt nicht? Stattdessen die Rust-Engine verwenden'}
      </button>
    </>
  )
}

function SetupProblem({ text }: { text: string }) {
  return (
    <p className="setup-problem" role="alert">
      <WarningIcon size={18} />
      <span>{text}</span>
    </p>
  )
}

interface LoginProps {
  /** Nobody knows yet whether someone is logged in. */
  waiting: boolean
  /** Rustify's own engine is at work: its login is in the user's browser, and it has no window to show. */
  native: boolean
  /** Why the login could not be brought up. */
  failure: string | null
  onShow(): Promise<boolean>
}

function Login({ waiting, native, failure, onShow }: LoginProps) {
  const reported = usePlayerValue((data) => data.status.problem ?? null)
  const problem = failure ?? reported
  // If Spotify takes unusually long, offer its window so the user can see what is going on there.
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!waiting) return setSlow(false)
    const t = setTimeout(() => setSlow(true), 12_000)
    return () => clearTimeout(t)
  }, [waiting])
  // The browser was asked to open; what happens there only shows once it is done, or went wrong.
  const [inBrowser, setInBrowser] = useState(false)
  useEffect(() => {
    if (problem) setInBrowser(false)
  }, [problem])
  const logIn = (): void => void onShow().then((shown) => setInBrowser(native && shown))
  const stuck = slow || problem !== null

  return (
    <main className="setup">
      <section className="setup-card material-thick">
        <span className="setup-mark">
          <NoteIcon size={30} />
        </span>
        {waiting ? (
          <>
            <h1>Verbinde mit Spotify …</h1>
            <p>{!slow ? 'Einen Moment, der Player startet.' : native ? 'Das dauert länger als üblich. Besteht eine Internetverbindung?' : 'Das dauert länger als üblich. Im Spotify-Fenster siehst du, woran es hängt.'}</p>
            {problem && <SetupProblem text={problem} />}
            {slow && !native ? (
              <button type="button" className="primary" onClick={logIn}>
                Spotify-Fenster zeigen
              </button>
            ) : (
              <span className="spinner is-large" role="status" aria-label="Lädt" />
            )}
          </>
        ) : (
          <>
            <h1>Bei Spotify anmelden</h1>
            <p>
              {!native
                ? 'Die Anmeldung läuft in einem eigenen Fenster direkt auf Spotifys Seite. Dein Passwort sieht nur Spotify; danach schließt sich das Fenster von selbst.'
                : inBrowser
                  ? 'Dein Browser ist offen. Melde dich dort bei Spotify an; sobald das erledigt ist, geht es hier von selbst weiter.'
                  : 'Die Anmeldung läuft in deinem Browser direkt auf Spotifys Seite. Dein Passwort sieht nur Spotify. Du brauchst Spotify Premium.'}
            </p>
            {problem && <SetupProblem text={problem} />}
            <button type="button" className="primary" onClick={logIn}>
              {!native ? 'Anmeldefenster öffnen' : inBrowser ? 'Browser noch einmal öffnen' : 'Im Browser anmelden'}
            </button>
          </>
        )}
        {(!waiting || stuck) && <OtherEngine native={native} />}
      </section>
    </main>
  )
}

/** One entry of the collection in the sidebar. Drawn again only when it becomes, or stops being, the open one. */
const SidebarRow = memo(function SidebarRow({ item, current }: { item: Entity; current: boolean }) {
  const { open } = useNav()
  return (
    <li>
      <button type="button" className={`sidebar-row${current ? ' is-current' : ''}`} onClick={() => open(item.uri)} {...aheadOnHover(item.uri)}>
        <Thumb src={smallArt(item.image, item.thumb)} round={item.kind === 'artist'} size={36} />
        <span className="row-text">
          <span className="row-title">{item.name}</span>
          <span className="row-sub">{item.subtitle}</span>
        </span>
      </button>
    </li>
  )
})

/** Search on top, then where one can go, then the library: its parts to choose from, and everything in the chosen one. */
const Sidebar = memo(function Sidebar({ onSearch, onNowPlaying, hasTrack }: { onSearch(): void; onNowPlaying(): void; hasTrack: boolean }) {
  const library = usePlayerValue((data) => data.library)
  const nav = useNav()
  const route = useRoute()
  const filter = useLibraryFilter()
  const openUri = 'uri' in route ? route.uri : null
  const shown = useMemo(() => (library.status === 'ready' ? library.data.filter((item) => inFilter(item, filter)) : []), [library, filter])

  return (
    <nav className="sidebar material-thick material-still" aria-label="Navigation">
      <SearchBox onSearch={onSearch} />
      <div className="sidebar-nav">
        <button type="button" className={`nav-item${route.view === 'library' ? ' is-current' : ''}`} onClick={() => nav.go({ view: 'library' })}>
          <LibraryIcon size={18} /> Bibliothek
        </button>
        {hasTrack && (
          <button type="button" className="nav-item" onClick={onNowPlaying}>
            <NoteIcon size={18} /> Now Playing
          </button>
        )}
      </div>
      <Segmented pill label="Teil der Bibliothek" value={filter} options={LIBRARY_FILTERS} onChange={setLibraryFilter} />
      {/* Keyed by the part shown, so that another part starts at its top. */}
      <ul key={filter} className="sidebar-list">
        {shown.map((item) => (
          <SidebarRow key={item.uri} item={item} current={item.uri === openUri} />
        ))}
        {library.status === 'ready' && shown.length === 0 && <li className="sidebar-note">Hier ist noch nichts.</li>}
        {library.status === 'error' && (
          <li className="sidebar-note">
            Die Sammlung konnte nicht geladen werden.
            {library.retry && (
              <button type="button" className="pill-btn" onClick={library.retry}>
                Nochmal versuchen
              </button>
            )}
          </li>
        )}
      </ul>
    </nav>
  )
})

/**
 * The search field at the top of the sidebar. Typing into it brings up what was found; emptying it
 * leaves whatever view is open where it is.
 */
function SearchBox({ onSearch }: { onSearch(): void }) {
  const text = useSearchText()
  const input = useRef<HTMLInputElement>(null)
  // Ctrl+K from anywhere lands here.
  useEffect(() => {
    const focus = (): void => {
      input.current?.focus()
      input.current?.select()
    }
    window.addEventListener(FOCUS_SEARCH, focus)
    return () => window.removeEventListener(FOCUS_SEARCH, focus)
  }, [])

  return (
    <label className="search-input">
      <SearchIcon size={17} />
      <input
        ref={input}
        value={text}
        placeholder="Suchen"
        aria-label="Suche"
        spellCheck={false}
        onChange={(e) => {
          setSearchText(e.target.value)
          if (e.target.value.trim()) onSearch()
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && text.trim()) onSearch()
          if (e.key === 'Escape') {
            // Handled here: it must not also close what is behind the field.
            e.stopPropagation()
            if (text) setSearchText('')
            else e.currentTarget.blur()
          }
        }}
      />
      {text ? (
        <button
          type="button"
          className="icon-btn is-small"
          aria-label="Suche leeren"
          onClick={() => {
            setSearchText('')
            input.current?.focus()
          }}
        >
          <CloseIcon size={14} />
        </button>
      ) : (
        <kbd>Strg K</kbd>
      )}
    </label>
  )
}

/** A short message at the bottom of the window. It leaves the way it came, so it stays for the length of its exit. */
function ToastView() {
  const toast = usePlayerValue((data) => data.toast)
  const shown = usePresence(toast, 220)
  if (!shown.value) return null
  return (
    <div key={shown.value.id} className={`toast material-thick${shown.value.kind === 'error' ? ' is-error' : ''}`} role={shown.value.kind === 'error' ? 'alert' : 'status'} data-state={shown.closing ? 'closing' : 'open'}>
      {shown.value.text}
    </div>
  )
}

/** Says quietly that there is no connection to Spotify, and why, while someone is logged in. */
function ConnectionNote() {
  const problem = usePlayerValue((data) => (data.status.ready ? null : (data.status.problem ?? null)))
  const shown = usePresence(problem, 220)
  if (!shown.value) return null
  return (
    <p className="connection-note material-thick" role="status" data-state={shown.closing ? 'closing' : 'open'}>
      <WarningIcon size={15} />
      <span>{shown.value}</span>
    </p>
  )
}

/**
 * Spotify does not give every account's music to Rustify's own engine; then Spotify's own player makes
 * the sound. Says so when that happens, and asks for the login that player needs.
 */
function SoundNote({ loggedIn }: { loggedIn: boolean }) {
  const sound = usePlayerValue((data) => data.status.sound)
  const before = useRef<typeof sound | null>(null)
  const known = usePlayerValue((data) => data.status.boot !== undefined || data.status.ready)
  useEffect(() => {
    if (!known) return
    // Only when it happens while the app is running; at the next start it is nothing new.
    if (before.current === undefined && sound) notify('Der Ton kommt ab jetzt über Spotifys eigenen Player. Einen Moment …')
    before.current = sound
  }, [sound, known])
  const logIn = (): void => void engine.showLogin(true).catch((err: unknown) => fail(`Das Anmeldefenster ließ sich nicht öffnen: ${reasonOf(err)}`))
  if (!loggedIn || (sound !== 'login' && sound !== 'failed')) return null
  return (
    <div className="alert material-thick" role="alert">
      <WarningIcon size={22} />
      <div>
        <strong>{sound === 'login' ? 'Für den Ton fehlt noch eine Anmeldung' : 'Der Ton konnte nicht gestartet werden'}</strong>
        <p>
          {sound === 'login'
            ? 'Spotify gibt den Ton für dein Konto nur an den eigenen Player heraus. Melde dich dort einmal an, danach läuft er unsichtbar im Hintergrund.'
            : 'Spotifys Player ließ sich nicht öffnen. Starte Rustify neu, um es noch einmal zu versuchen.'}
        </p>
      </div>
      <button type="button" className="primary" onClick={sound === 'login' ? logIn : () => void engine.shell.restart().catch((err: unknown) => fail(reasonOf(err)))}>
        {sound === 'login' ? 'Anmelden' : 'Neu starten'}
      </button>
    </div>
  )
}

type Direction = 'forward' | 'back'

function useHistory(startUri: string | null): Nav & { route: Route; back(): void; forward(): void; canBack: boolean; canForward: boolean; direction: Direction } {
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

function Shell() {
  // Each of these is one piece of what the player is doing. The shell is drawn again when one of them
  // changes, a new track for one, and not with every second that passes.
  const knownLoggedIn = usePlayerValue((data) => data.status.loggedIn)
  const blocked = usePlayerValue((data) => data.status.blocked)
  const track = useTrack()
  const speaking = usePlayback((state) => state?.djSpeaking ?? false)
  const update = useUpdate()
  const settings = useSettings()
  const history = useHistory(PREVIEW.get('open'))
  const [nowPlaying, setNowPlaying] = useState(!PREVIEW.has('browse'))
  const [settingsOpen, setSettingsOpen] = useState(PREVIEW.has('settings'))
  const [mini, setMiniState] = useState(PREVIEW.has('mini'))
  // Until Spotify has said who is there, someone who was logged in last time is taken to still be:
  // the app opens straight into their library instead of a waiting screen.
  const loggedIn = knownLoggedIn ?? rememberedLibrary !== null
  const sheetOpen = nowPlaying && track !== null && loggedIn
  // It leaves the way it came, so it stays mounted for the length of its exit.
  const settingsPanel = usePresence(settingsOpen ? true : null, 280)
  const [jamOpen, setJamOpen] = useState(PREVIEW.has('jampanel'))
  const jamPanel = usePresence(jamOpen ? true : null, 280)
  const openJam = useCallback(() => setJamOpen(true), [])
  // Asked once Spotify is there, so that a Jam begun on a phone shows here too.
  const ready = usePlayerValue((data) => data.status.ready)
  useEffect(() => {
    if (ready) lookForJam()
  }, [ready])

  const { go: historyGo, open: historyOpen, route } = history
  // Going anywhere in the browser part brings it to the front. The same object for good, so that
  // whatever only asks to go somewhere is not drawn again with every step.
  const nav = useMemo<Nav>(
    () => ({
      go(next) {
        historyGo(next)
        setNowPlaying(false)
      },
      open(uri) {
        historyOpen(uri)
        setNowPlaying(false)
      }
    }),
    [historyGo, historyOpen]
  )

  const setMini = useCallback((on: boolean) => {
    setMiniState(on)
    setSettingsOpen(false)
    void engine.shell.miniPlayer(on).catch(() => setMiniState(false))
  }, [])
  const showSearch = useCallback(() => nav.go({ view: 'search' }), [nav])
  const showNowPlaying = useCallback(() => setNowPlaying(true), [])
  const hideNowPlaying = useCallback(() => setNowPlaying(false), [])
  const flipNowPlaying = useCallback(() => setNowPlaying((v) => !v), [])

  const native = useNativeEngine()
  const [loginFailure, setLoginFailure] = useState<string | null>(null)
  const showLogin = useCallback(
    (visible: boolean): Promise<boolean> =>
      engine.showLogin(visible).then(
        () => {
          setLoginFailure(null)
          return true
        },
        (err: unknown) => {
          setLoginFailure(`Die Anmeldung konnte nicht geöffnet werden: ${reasonOf(err)}`)
          return false
        }
      ),
    []
  )
  // Spotify's own window is only needed while logged out. The user's browser, where the login of
  // Rustify's own engine happens, is opened when they ask for it and never by itself.
  useEffect(() => {
    if (knownLoggedIn !== null && !native) void showLogin(!knownLoggedIn)
  }, [knownLoggedIn, native, showLogin])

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
  // A track without a clip answers with a failure as often as not; that is not worth asking again.
  const clipAnswer = useEngineData(wantsClip && track && !speaking ? `clip:${track.uri}` : null, (api) => api.clip(track!.uri), false)
  const [brokenClip, setBrokenClip] = useState<string | null>(null)
  const clipUrl = wantsClip && track && !speaking && clipAnswer.status === 'ready' ? clipAnswer.data : null
  const clip = clipUrl !== brokenClip ? clipUrl : null
  const failClip = useCallback(() => setBrokenClip(clipUrl), [clipUrl])

  // The cover's main colour tints the interface, if wanted.
  const cover = track?.cover ?? null
  // Read off the small version where there is one: the colours are the same, and it is a fraction of the download.
  const swatch = track?.thumb ?? cover
  useEffect(() => {
    let stale = false
    if (!swatch) {
      applyAccent(null)
      return
    }
    void paletteOf(swatch).then((palette) => {
      if (stale) return
      applyAccent(settings.accentFromCover ? (palette?.[0] ?? null) : null)
    })
    return () => {
      stale = true
    }
  }, [swatch, settings.accentFromCover])

  // Rows show small pictures, so the large cover of the next track is no longer loaded by the queue.
  // It is fetched ahead here, to be there the moment the track changes.
  const nextCover = usePlayerValue((data) => data.upNext[0]?.cover ?? null)
  useEffect(() => {
    if (nextCover) new Image().src = nextCover
  }, [nextCover])

  // The handler sees what is current through this, so it is put on the window once and stays there.
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {})
  onKey.current = (e) => {
    const target = e.target instanceof HTMLElement ? e.target : null
    const typing = !!target?.closest('input, textarea')
    const ctrl = e.ctrlKey || e.metaKey
    const key = e.key.toLowerCase()
    const done = (): void => e.preventDefault()

    if (e.key === 'Escape') {
      if (jamOpen) setJamOpen(false)
      else if (settingsOpen) setSettingsOpen(false)
      else if (sheetOpen) setNowPlaying(false)
      return
    }
    if (!loggedIn) return
    if (ctrl && key === 'k') {
      done()
      // At once and not a moment later, or the first letters typed would go nowhere. While Now Playing
      // or a panel is over it, the field could not take the cursor, so those go first.
      flushSync(() => {
        setNowPlaying(false)
        setSettingsOpen(false)
        setJamOpen(false)
      })
      return void window.dispatchEvent(new Event(FOCUS_SEARCH))
    }
    // Only where a list is open is there anything listening for it.
    if (ctrl && key === 'f' && !sheetOpen && !settingsOpen && !jamOpen) return done(), void window.dispatchEvent(new Event(FOCUS_LIST_SEARCH))
    if (ctrl && key === 'l') return done(), setNowPlaying((v) => !v)
    if (ctrl && key === 'm') return done(), setMini(!mini)
    if (ctrl && key === ',') return done(), setSettingsOpen((v) => !v)
    if (e.altKey && e.key === 'ArrowLeft') return done(), history.back()
    if (e.altKey && e.key === 'ArrowRight') return done(), history.forward()
    // What is playing at the moment of the key press, not as of the last time this was drawn.
    const state = playerNow().state
    if (typing || !state?.track) return

    if (ctrl && e.key === 'ArrowRight') return done(), run((api) => api.next())
    if (ctrl && e.key === 'ArrowLeft') return done(), run((api) => api.previous())
    if (ctrl && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && state.volume !== null) {
      return done(), changeVolume(e.key === 'ArrowUp' ? 0.05 : -0.05)
    }
    if (ctrl || e.altKey) return
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      return done(), seekBy(e.key === 'ArrowRight' ? 5000 : -5000)
    }
    if (key === 'm' && state.volume !== null) return toggleMute()
    if (e.code === 'Space' && !target?.closest('button, [role=slider], [role=switch], [role=radio]')) return done(), toggle()
  }
  // The side buttons of a mouse go back and forward, as in a browser.
  const onMouse = useRef<(e: MouseEvent) => void>(() => {})
  onMouse.current = (e) => {
    if (e.button === 3) history.back()
    else if (e.button === 4) history.forward()
  }
  useEffect(() => {
    const key = (e: KeyboardEvent): void => onKey.current(e)
    const mouse = (e: MouseEvent): void => onMouse.current(e)
    window.addEventListener('keydown', key)
    window.addEventListener('mouseup', mouse)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('mouseup', mouse)
    }
  }, [])

  const background = <Background cover={cover} image={settings.background} />

  if (mini) {
    return (
      <>
        {background}
        <MiniPlayer onRestore={() => setMini(false)} />
      </>
    )
  }

  if (!loggedIn) {
    return (
      <>
        {background}
        <TitleBar />
        <Login waiting={knownLoggedIn === null} native={native} failure={loginFailure} onShow={() => showLogin(true)} />
      </>
    )
  }

  return (
    <NavContext.Provider value={nav}>
      <RouteContext.Provider value={route}>
      {background}
      <TitleBar
        left={
          sheetOpen ? (
            <button type="button" className="icon-btn is-small" aria-label="Now Playing schließen" title="Zu Bibliothek und Suche (Esc)" onClick={hideNowPlaying}>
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
            {sheetOpen && settings.stageLayout === 'spotlight' && (
              <button
                type="button"
                className={`icon-btn is-small${settings.spotLyrics ? ' is-on' : ''}`}
                aria-label="Lyrics"
                aria-pressed={settings.spotLyrics}
                title={settings.spotLyrics ? 'Cover statt Lyrics zeigen' : 'Lyrics zeigen'}
                onClick={() => updateSettings({ spotLyrics: !settings.spotLyrics })}
              >
                <LyricsIcon size={18} />
              </button>
            )}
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
        <Sidebar hasTrack={track !== null} onSearch={showSearch} onNowPlaying={showNowPlaying} />
        <div className="content material-thick material-still">
          {/* Keyed by where it is, so that every view arrives afresh and scrolled to its top. */}
          <div className="content-scroll" key={routeKey(route)} data-direction={history.direction}>
            {route.view === 'search' && <SearchView />}
            {route.view === 'library' && <LibraryView />}
            {route.view === 'list' && <ListView uri={route.uri} />}
            {route.view === 'artist' && <ArtistView uri={route.uri} />}
          </div>
        </div>
        {sidePanel && <SidePanel kind={sidePanel} />}
      </div>

      {track && <NowPlaying open={sheetOpen} onClose={hideNowPlaying} clip={clip} onClipFail={failClip} />}

      <div className="dock">
        <ToastView />
        <ConnectionNote />
        <SoundNote loggedIn={loggedIn} />
        {blocked && (
          <div className="alert material-thick" role="alert">
            <WarningIcon size={22} />
            <div>
              <strong>Spotify verweigert gerade die Wiedergabe</strong>
              <p>Titel würden nach wenigen Sekunden überspringen, deshalb wurde pausiert. Eine neue Anmeldung behebt das in der Regel.</p>
            </div>
            <button type="button" className="primary" onClick={freshLogin}>
              Neu anmelden
            </button>
          </div>
        )}
        {update.offered && (
          <div className="alert is-update material-thick" role="status">
            <div>
              <strong>Rustify {update.offered} ist da</strong>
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
        {track && <TransportBar onExpand={flipNowPlaying} onJam={openJam} />}
      </div>

      {settingsPanel.value && <Settings closing={settingsPanel.closing} update={update} onClose={() => setSettingsOpen(false)} />}
      {jamPanel.value && <JamPanel closing={jamPanel.closing} onClose={() => setJamOpen(false)} />}
      </RouteContext.Provider>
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
