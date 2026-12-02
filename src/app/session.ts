import { engine } from '../platform/engine'

/**
 * Throws away the Spotify session and starts over with a new login. This is what lifts Spotify's
 * refusal of playback licences. The settings are not touched by it: the shell keeps them, apart from
 * the browser storage that the reset wipes.
 */
export async function freshLogin(): Promise<void> {
  await engine.shell.resetSession()
}
