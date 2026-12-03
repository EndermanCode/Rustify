// A panel of the user's choice on the right of the browsing views, for windows wide enough to spare
// the room: the queue, the lyrics or the cover of what is playing.

import { DJ_URI } from '../../core/protocol'
import { keyed } from '../../core/share'
import { useEngineData, usePlayback, usePlayerValue, useTrack } from '../player'
import type { Settings } from '../settings'
import { Cover, LyricsView, QueueRow } from './NowPlaying'

export const PANEL_TITLE: Record<Exclude<Settings['sidePanel'], 'off'>, string> = { queue: 'Warteschlange', lyrics: 'Lyrics', cover: 'Läuft gerade' }

function PanelLyrics({ uri }: { uri: string }) {
  const lyrics = useEngineData(`lyrics:${uri}`, (api) => api.lyrics(uri))
  return <LyricsView lyrics={lyrics.status === 'ready' ? lyrics.data : lyrics.status === 'loading' ? 'loading' : null} />
}

function UpNext({ limit }: { limit: number }) {
  const next = usePlayerValue((data) => data.upNext)
  const dj = usePlayback((state) => state?.contextUri === DJ_URI)
  return (
    <>
      {dj && <p className="queue-note">Der nächste Titel bleibt eine Überraschung.</p>}
      {next.length > 0 && (
        <>
          <h2>Als Nächstes</h2>
          <ul>
            {keyed(next.slice(0, limit)).map(([key, track]) => (
              <QueueRow key={key} track={track} />
            ))}
          </ul>
        </>
      )}
    </>
  )
}

export function SidePanel({ kind }: { kind: Exclude<Settings['sidePanel'], 'off'> }) {
  const track = useTrack()
  const djSpeaking = usePlayback((state) => state?.djSpeaking ?? false)
  if (!track) return null

  return (
    // Keyed by its kind, so choosing another one in the settings brings it in afresh.
    <aside key={kind} className={`panel panel-${kind} material-thick material-still`} aria-label={PANEL_TITLE[kind]}>
      {kind === 'queue' && (
        <div className="panel-scroll">
          <h2>Läuft gerade</h2>
          <ul>
            <QueueRow track={track} active />
          </ul>
          <UpNext limit={50} />
        </div>
      )}
      {kind === 'lyrics' && (
        <>
          <h2>Lyrics</h2>
          {djSpeaking ? <LyricsView lyrics={null} none="DJ Ben spricht gerade." /> : <PanelLyrics uri={track.uri} />}
        </>
      )}
      {kind === 'cover' && (
        <div className="panel-scroll">
          <Cover src={track.cover} />
          <div className="panel-meta swap-in" key={track.uri}>
            <p className="panel-title" title={track.name}>
              {track.name}
            </p>
            <p className="row-sub" title={track.artists}>
              {track.artists}
            </p>
          </div>
          <UpNext limit={20} />
        </div>
      )}
    </aside>
  )
}
