// A panel of the user's choice on the right of the browsing views, for windows wide enough to spare
// the room: the queue, the lyrics or the cover of what is playing.

import { DJ_URI, upcoming, type PlayerState } from '../../core/protocol'
import { useEngineData } from '../player'
import type { Settings } from '../settings'
import { Cover, LyricsView, QueueRow } from './NowPlaying'

export const PANEL_TITLE: Record<Exclude<Settings['sidePanel'], 'off'>, string> = { queue: 'Warteschlange', lyrics: 'Lyrics', cover: 'Läuft gerade' }

function PanelLyrics({ uri, position }: { uri: string; position: number }) {
  const lyrics = useEngineData(`lyrics:${uri}`, (api) => api.lyrics(uri))
  return <LyricsView lyrics={lyrics.status === 'ready' ? lyrics.data : lyrics.status === 'loading' ? 'loading' : null} position={position} />
}

export function SidePanel({ kind, state, position }: { kind: Exclude<Settings['sidePanel'], 'off'>; state: PlayerState; position: number }) {
  const track = state.track!
  // A track whose title has not arrived yet would be an empty row; it joins the list once it has one.
  const next = upcoming(state).filter((t) => t.name)
  const upNext = (limit: number) => (
    <>
      {state.contextUri === DJ_URI && <p className="queue-note">Der nächste Titel bleibt eine Überraschung.</p>}
      {next.length > 0 && (
        <>
          <h2>Als Nächstes</h2>
          <ul>
            {next.slice(0, limit).map((t, i) => (
              <QueueRow key={`${t.uid ?? t.uri}-${i}`} track={t} />
            ))}
          </ul>
        </>
      )}
    </>
  )

  return (
    // Keyed by its kind, so choosing another one in the settings brings it in afresh.
    <aside key={kind} className={`panel panel-${kind} material-thick`} aria-label={PANEL_TITLE[kind]}>
      {kind === 'queue' && (
        <div className="panel-scroll">
          <h2>Läuft gerade</h2>
          <ul>
            <QueueRow track={track} active />
          </ul>
          {upNext(50)}
        </div>
      )}
      {kind === 'lyrics' && (
        <>
          <h2>Lyrics</h2>
          {state.djSpeaking ? <LyricsView lyrics={null} position={position} none="DJ Ben spricht gerade." /> : <PanelLyrics uri={track.uri} position={position} />}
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
          {upNext(20)}
        </div>
      )}
    </aside>
  )
}
