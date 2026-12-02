// The UI's connection to the engine: remote calls over Tauri events, or a mock when run in a plain browser.

import { invoke } from '@tauri-apps/api/core'
import { getVersion } from '@tauri-apps/api/app'
import { emit, listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { EVENTS, type EngineApi, type EngineMethod, type EngineStatus, type PlayerState, type RpcReply, type RpcRequest } from '../core/protocol'
import { note } from './log'
import { createMockEngine } from './mockEngine'

export interface Engine {
  api: EngineApi
  onState(handler: (state: PlayerState) => void): () => void
  onStatus(handler: (status: EngineStatus) => void): () => void
  /** Shows or hides Spotify's own window, which is only needed for logging in. */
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
  /** Whether the app starts with Windows, waiting in the tray. */
  autostart(): Promise<boolean>
  setAutostart(enabled: boolean): Promise<void>
  /** Forgets the Spotify login and all stored data, giving a brand-new session. */
  resetSession(): Promise<void>
  version(): Promise<string>
  /** The version of a newer release of the app, or null if there is none. `dev` includes the dev releases. */
  checkUpdate(dev: boolean): Promise<string | null>
  /** Downloads and installs that release without showing the setup; the app restarts when it is done. */
  installUpdate(version: string): Promise<void>
}

const CALL_TIMEOUT_MS = 20_000
/** How long a call made right at the start waits for the engine to come up at all. */
const STARTUP_TIMEOUT_MS = 45_000

function createTauriEngine(): Engine {
  let nextId = 1
  const pending = new Map<number, { resolve(value: unknown): void; reject(err: Error): void; timer: ReturnType<typeof setTimeout> }>()

  void listen<RpcReply>(EVENTS.reply, ({ payload }) => {
    const call = pending.get(payload.id)
    if (!call) return
    pending.delete(payload.id)
    clearTimeout(call.timer)
    if (payload.ok) call.resolve(payload.result)
    else call.reject(new Error(payload.error ?? 'Unbekannter Fehler'))
  })

  // The engine announces its status as soon as it listens. A call sent before that would reach nobody,
  // so calls made during the start are held back until then.
  let isUp = false
  let markUp = (): void => {}
  const up = new Promise<void>((resolve) => (markUp = resolve))
  let boot: string | undefined
  let sawReady = false
  void listen<EngineStatus>(EVENTS.status, ({ payload }) => {
    isUp = true
    markUp()
    // Next to the engine's own `startup` line, this says how long the news took to get here.
    if (payload?.ready && !sawReady) {
      sawReady = true
      note('ui knows the player is ready')
    }
    // Spotify's page was loaded anew, as after a fresh login: what it was asked before is lost with the
    // old page. Saying so at once lets the askers ask again, instead of waiting out the time limit.
    if (boot !== undefined && payload?.boot !== undefined && payload.boot !== boot) {
      for (const [id, waiting] of pending) {
        pending.delete(id)
        clearTimeout(waiting.timer)
        waiting.reject(new Error('Spotify wurde neu geladen.'))
      }
    }
    boot = payload?.boot ?? boot
  }).then(() => emit(EVENTS.hello))

  const call = (method: EngineMethod, args: unknown[]): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const id = nextId++
      const timer = setTimeout(
        () => {
          pending.delete(id)
          reject(new Error('Spotify antwortet nicht.'))
        },
        isUp ? CALL_TIMEOUT_MS : STARTUP_TIMEOUT_MS
      )
      pending.set(id, { resolve, reject, timer })
      const request: RpcRequest = { id, method, args }
      void up.then(() => {
        if (pending.has(id)) emit(EVENTS.call, request).catch(reject)
      })
    })

  // Every method of EngineApi becomes a remote call of the same name.
  const api = new Proxy({} as EngineApi, {
    get: (_target, method: string) => (...args: unknown[]) => call(method as EngineMethod, args)
  })

  function subscribe<T>(event: string, handler: (payload: T) => void): () => void {
    let stopped = false
    let unlisten: (() => void) | undefined
    void listen<T>(event, ({ payload }) => handler(payload)).then((fn) => {
      if (stopped) fn()
      else {
        unlisten = fn
        // Ask the engine to repeat what it already announced before this window was listening.
        void emit(EVENTS.hello)
      }
    })
    return () => {
      stopped = true
      unlisten?.()
    }
  }

  return {
    api,
    onState: (handler) => subscribe(EVENTS.state, handler),
    onStatus: (handler) => subscribe(EVENTS.status, handler),
    showLogin: (visible) => invoke('engine_visible', { visible }),
    shell: {
      native: true,
      minimize: () => void getCurrentWindow().minimize(),
      toggleMaximize: () => void getCurrentWindow().toggleMaximize(),
      close: () => void getCurrentWindow().close(),
      miniPlayer: (on) => invoke('mini_player', { on }),
      setCloseToTray: (enabled) => invoke('set_close_to_tray', { enabled }),
      autostart: () => invoke('autostart_get'),
      setAutostart: (enabled) => invoke('autostart_set', { enabled }),
      resetSession: () => invoke('reset_session'),
      version: getVersion,
      checkUpdate: (dev) => invoke('update_check', { dev }),
      installUpdate: (version) => invoke('update_install', { version })
    }
  }
}

export const engine: Engine = '__TAURI_INTERNALS__' in window ? createTauriEngine() : createMockEngine()
