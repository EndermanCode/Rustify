import type { EngineStatus } from '../core/protocol'
import { engine } from '../platform/engine'
import { fail, usePlayerValue } from './playerStore'
import { getSettings, keepEngine, type Settings } from './settings'

/** What went wrong, in words. What the shell refuses arrives as plain text and not as an `Error`. */
export const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** Until the engine has said which one it is, the one chosen in the settings is taken to be the one running. */
const isNative = (status: EngineStatus): boolean => status.native ?? (status.boot === undefined && getSettings().engine === 'native')

/** Whether Rustify's own engine is at work, and not Spotify's web player. */
export const useNativeEngine = (): boolean => usePlayerValue((data) => isNative(data.status))

/** Starts the app anew with the other engine. Each keeps a login of its own. */
export async function switchEngine(to: Settings['engine']): Promise<void> {
  try {
    await keepEngine(to)
    await engine.shell.restart()
  } catch (err) {
    fail(`Die Engine konnte nicht gewechselt werden: ${reasonOf(err)}`)
    throw err
  }
}

/**
 * Throws away the Spotify session and starts over with a new login. This is what lifts Spotify's
 * refusal of playback licences. The settings are not touched by it: the shell keeps them, apart from
 * the browser storage that the reset wipes.
 */
export function freshLogin(): void {
  engine.shell.resetSession().catch((err: unknown) => fail(`Die Sitzung konnte nicht zurückgesetzt werden: ${reasonOf(err)}`))
}
