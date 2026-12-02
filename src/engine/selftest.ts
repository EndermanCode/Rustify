// Diagnostic run against the live web player, started with RUSTIFY_SELFTEST=1. Results go to engine.log.
// Checks whether "play from this track" lands on the right track when commands are paced slowly,
// and counts DRM licence answers to tell wrong commands apart from Spotify skipping on its own.

import { api, currentSong as songElement } from './api'
import { session } from './net'

type Log = (message: string, data?: unknown) => void
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const ps = () => session.cluster?.player_state

export async function selftest(log: Log, ready: () => boolean): Promise<void> {
  for (let i = 0; i < 60 && !ready(); i++) await sleep(500)
  if (!ready()) return log('selftest', { abgebrochen: 'Engine wurde nicht bereit', loggedIn: session.loggedIn })
  await sleep(3000)

  const search = await api.search('daft punk discovery')
  const album = await api.album(search.albums[0].uri)
  const uris = album.tracks.map((t) => t.uri)

  // Sample the playing track once per second, to see every change and not just the end result.
  const seen: string[] = []
  let last = ''
  const sampler = setInterval(() => {
    const n = uris.indexOf(ps()?.track?.uri) + 1
    const el = songElement()
    const mark = `#${n}@${el ? Math.round(el.currentTime) : '-'}`
    if (`#${n}` !== last) {
      last = `#${n}`
      seen.push(mark)
    }
  }, 500)

  const step = async (name: string, run: () => Promise<unknown> | unknown, waitMs: number): Promise<void> => {
    seen.length = 0
    let extra: unknown = null
    try {
      extra = (await run()) ?? null
    } catch (err) {
      extra = 'FEHLER: ' + (err instanceof Error ? err.message : String(err))
    }
    await sleep(waitMs)
    const el = songElement()
    log('selftest', { schritt: name, extra, verlauf: seen.join(' → '), jetzt: uris.indexOf(ps()?.track?.uri) + 1, pos: el ? Math.round(el.currentTime) : null, lizenzen: { ...session.licences }, queue: (ps()?.next_tracks ?? []).slice(0, 4).map((t: { uri: string; provider: string }) => `${uris.indexOf(t.uri) + 1}:${t.provider}`) })
  }

  await step('start', () => ({ aktivHier: session.cluster?.active_device_id === session.deviceId, shuffle: ps()?.options?.shuffling_context }), 0)
  await step('play ab titel 4', () => api.play({ contextUri: album.contextUri, trackUri: uris[3], trackUid: album.tracks[3].uid, index: 3 }), 14_000)
  await step('play ab titel 8', () => api.play({ contextUri: album.contextUri, trackUri: uris[7], trackUid: album.tracks[7].uid, index: 7 }), 14_000)
  await step('next', () => api.next(), 10_000)
  await step('play album ganz', () => api.play({ contextUri: album.contextUri }), 12_000)
  // A jump within the queue, first to an entry of the album, then to a track queued by hand.
  const entry = (at: number): { uri: string; uid?: string; provider?: string } | undefined => ps()?.next_tracks?.[at]
  await step('sprung zum 3. der warteschlange', () => {
    const to = entry(2)
    return to ? api.skipTo({ uri: to.uri, uid: to.uid || undefined, provider: to.provider }) : 'warteschlange zu kurz'
  }, 10_000)
  await step('eingereiht und hingesprungen', async () => {
    await api.queueAdd(uris[0])
    await sleep(1500)
    const to = (ps()?.next_tracks ?? []).find((t: { uri: string; provider: string }) => t.uri === uris[0] && t.provider === 'queue')
    return to ? api.skipTo({ uri: to.uri, uid: to.uid || undefined, provider: to.provider }) : 'eintrag nicht gefunden'
  }, 10_000)
  await step('pause am ende', () => (songElement()?.paused === false ? api.toggle() : 'schon pausiert'), 1500)
  clearInterval(sampler)
  log('selftest done')
}
