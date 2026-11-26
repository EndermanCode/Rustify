import { engine } from '../platform/engine'
import { getSettings, persistSettings } from './settings'

/**
 * Throws away the Spotify session and starts over with a new login. This is what lifts Spotify's
 * refusal of playback licences. The reset wipes this window's storage too, so the settings are
 * written back; the wipe finishes a moment after the call returns, hence the repeats.
 */
export async function freshLogin(): Promise<void> {
  await engine.shell.resetSession()
  for (const delay of [0, 1500, 5000]) setTimeout(persistSettings, delay)
  await engine.shell.setCloseToTray(getSettings().closeToTray)
}
