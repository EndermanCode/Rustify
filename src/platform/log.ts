// Notes for the app's log file, for finding out afterwards what happened on a machine nobody was watching.

import { emit } from '@tauri-apps/api/event'
import { EVENTS } from '../core/protocol'

/** Writes a line to `engine.log`, next to what the engine reports. In a plain browser it goes to the console. */
export function note(message: string, data?: unknown): void {
  if ('__TAURI_INTERNALS__' in window) void emit(EVENTS.log, { at: new Date().toISOString(), message, data }).catch(() => {})
  else console.debug(message, data)
}
