// The UI's connection to the engine: through the desktop shell, or a mock when run in a plain browser.

import { invoke } from '@tauri-apps/api/core'
import { getVersion } from '@tauri-apps/api/app'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { EngineApi, EngineMethod, EngineStatus, PlayerState } from '../core/protocol'
import { note } from './log'
import { createMockEngine } from './mockEngine'

export interface Engine {
  api: EngineApi
  onState(handler: (state: PlayerState) => void): () => void
  onStatus(handler: (status: EngineStatus) => void): () => void
  /**
   * Has the user log in. With the web player that is Spotify's own window, shown or hidden; Rustify's own
   * engine opens the login in the user's browser, and has nothing to hide.
   */
  showLogin(visible: boolean): Promise<void>
  shell: Shell
}

/** What the desktop shell offers beyond playback: the window itself and the Spotify session. */
export interface Shell {
  /** False in a plain browser, where there is no window to control. */
  native: boolean
  minimize(): void
  toggleMaximize(): void
  close(): void
  /** Shrinks the window to a small always-on-top player, or restores it. */
  miniPlayer(on: boolean): Promise<void>
  setCloseToTray(enabled: boolean): Promise<void>
  /** The token of the Jam that a short link (`https://spotify.link/…`) invites into. */
  jamInvitation(link: string): Promise<string>
  /** Whether the app starts with Windows, waiting in the tray. */
  autostart(): Promise<boolean>
  setAutostart(enabled: boolean): Promise<void>
  /** Forgets the Spotify login and all stored data, giving a brand-new session. */
  resetSession(): Promise<void>
  /** Starts the app anew, with the engine chosen in the settings. */
  restart(): Promise<void>
  version(): Promise<string>
  /** The version of a newer release of the app, or null if there is none. `dev` includes the dev releases. */
  checkUpdate(dev: boolean): Promise<string | null>
  /** Downloads and installs that release without showing the setup; the app restarts when it is done. */
  installUpdate(version: string): Promise<void>
}

/** A piece of news from the shell, numbered so that the later of two can be told. */
interface News<T> {
  seq: number
  data: T
}

function createTauriEngine(): Engine {
  // Every method of EngineApi becomes a call of the same name. The shell carries it to the engine and
  // brings the answer back; it also holds a call back until the engine listens, and gives up on one
  // that is not answered.
  const api = new Proxy({} as EngineApi, {
    get: (_target, method: string) => (...args: unknown[]) =>
      invoke('engine_call', { method: method as EngineMethod, args }).catch((err: unknown) => {
        throw err instanceof Error ? err : new Error(String(err))
      })
  })

  const handlers = { status: new Set<(status: EngineStatus) => void>(), state: new Set<(state: PlayerState) => void>() }
  const latest: { status: News<EngineStatus> | null; state: News<PlayerState> | null } = { status: null, state: null }
  let sawReady = false

  // An update and the answer to "what is the state" come separately and may overtake each other;
  // whichever carries the lower number is old news.
  function take<K extends 'status' | 'state'>(kind: K, news: News<K extends 'status' ? EngineStatus : PlayerState>): void {
    const had = latest[kind]
    if (had && news.seq <= had.seq) return
    latest[kind] = news as never
    for (const handler of handlers[kind]) (handler as (data: unknown) => void)(news.data)
    // Next to the engine's own `startup` line, this says how long the news took to get here.
    if (kind === 'status' && (news.data as EngineStatus).ready && !sawReady) {
      sawReady = true
      note('ui knows the player is ready')
    }
  }

  void Promise.all([listen<News<EngineStatus>>('ui:status', ({ payload }) => take('status', payload)), listen<News<PlayerState>>('ui:state', ({ payload }) => take('state', payload))])
    // Asked only once the listening is in place, so that nothing can fall between the two.
    .then(() => invoke<{ seq: number; status: EngineStatus | null; state: PlayerState | null }>('engine_snapshot'))
    .then(({ seq, status, state }) => {
      if (status) take('status', { seq, data: status })
      if (state) take('state', { seq, data: state })
    })
    .catch((err) => note('could not reach the shell', String(err)))

  function subscribe<T>(set: Set<(data: T) => void>, known: () => T | undefined, handler: (data: T) => void): () => void {
    set.add(handler)
    // Whoever comes later hears at once what is already known.
    const now = known()
    if (now !== undefined) queueMicrotask(() => set.has(handler) && handler(now))
    return () => set.delete(handler)
  }

  return {
    api,
    onState: (handler) => subscribe(handlers.state, () => latest.state?.data, handler),
    onStatus: (handler) => subscribe(handlers.status, () => latest.status?.data, handler),
    showLogin: (visible) => invoke('engine_visible', { visible }),
    shell: {
      native: true,
      minimize: () => void getCurrentWindow().minimize(),
      toggleMaximize: () => void getCurrentWindow().toggleMaximize(),
      close: () => void getCurrentWindow().close(),
      miniPlayer: (on) => invoke('mini_player', { on }),
      setCloseToTray: (enabled) => invoke('set_close_to_tray', { enabled }),
      jamInvitation: (link) => invoke('jam_invitation', { link }),
      autostart: () => invoke('autostart_get'),
      setAutostart: (enabled) => invoke('autostart_set', { enabled }),
      resetSession: () => invoke('reset_session'),
      restart: () => invoke('app_restart'),
      version: getVersion,
      checkUpdate: (dev) => invoke('update_check', { dev }),
      installUpdate: (version) => invoke('update_install', { version })
    }
  }
}

export const engine: Engine = '__TAURI_INTERNALS__' in window ? createTauriEngine() : createMockEngine()
