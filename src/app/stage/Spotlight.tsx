// The other way to lay out Now Playing: what is playing fills the whole window, a tall clock stands
// above it, and in front of it either the line being sung, very large, or the covers of what was and
// what comes next in a row. The queue floats beside it on a pane of glass.

import { memo, useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { activeIndex } from '../../core/lrc'
import { DJ_URI, type Track } from '../../core/protocol'
import { Clock } from '../components/Clock'
import { NoteIcon } from '../components/icons'
import { SoftImage } from '../components/SoftImage'
import { LikeButton } from '../components/LikeButton'
import { Equalizer } from '../components/lists'
import { REDUCED_MOTION } from '../motion'
import { skipTo, useEngineData, usePlayback, usePlayerValue, usePositionOf, useTrack } from '../player'
import { useCrossfade } from '../presence'
import { useSettings } from '../settings'
import { QueueList, QueueRow } from '../views/NowPlaying'

/** Lines light up slightly early so the eye arrives before the voice. */
const LEAD_MS = 180
/** How many covers stand on each side of the one playing. */
const BEFORE = 2
const AFTER = 3

interface BackdropProps {
  cover: string | null
  clip: string | null
  playing: boolean
  onClipFail(): void
}

/** The picture behind everything, across the whole window: the clip while there is one, else the cover. */
function Backdrop({ cover, clip, playing, onClipFail }: BackdropProps) {
  const layers = useCrossfade(cover, cover, 900)
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const el = video.current
    if (!el) return
    if (playing) void el.play().catch(() => {})
    else el.pause()
  }, [playing, clip])

  return (
    <div className="spot-backdrop" aria-hidden="true">
      {layers.map((layer) => (
        <SoftImage key={layer.key} className="spot-cover" src={layer.item} blur={18} tone="saturate(1.35) brightness(0.72)" />
      ))}
      {clip && <SpotVideo clip={clip} video={video} onClipFail={onClipFail} />}
      <div className="spot-shade" />
    </div>
  )
}

function SpotVideo({ clip, video, onClipFail }: { clip: string; video: RefObject<HTMLVideoElement | null>; onClipFail(): void }) {
  return <video key={clip} ref={video} className="spot-video" src={clip} muted loop playsInline preload="auto" disablePictureInPicture onCanPlay={(e) => (e.currentTarget.dataset.ready = '')} onError={onClipFail} />
}

/**
 * Only the line being sung, as large as the window allows. A new line comes in as a new element, so it
 * plays its entrance; a pause between lines shows a note.
 */
function SungLine({ text, index }: { text: string; index: number }) {
  // Long lines get smaller, so that a whole line still fits between the clock and the dock.
  const scale = text.length > 42 ? 0.62 : text.length > 26 ? 0.78 : 1
  return (
    <section className="spot-lyric" aria-label="Lyrics" aria-live="off">
      <p key={`${index}-${text}`} className={text ? undefined : 'is-rest'} style={{ '--line-scale': scale } as CSSProperties}>
        {text || '♪'}
      </p>
    </section>
  )
}

/** The last few tracks that played, most recent last, kept while the view is open. */
function useRecent(track: Track): Track[] {
  const [recent, setRecent] = useState<Track[]>([])
  const last = useRef(track)
  useEffect(() => {
    const before = last.current
    last.current = track
    if (before.uri === track.uri) return
    setRecent((list) => [...list.filter((t) => t.uri !== before.uri && t.uri !== track.uri), before].slice(-BEFORE))
  }, [track])
  return recent
}

/** The covers in a row seen at an angle: what played on the left, what is playing in front, what comes on the right. */
const CoverFlow = memo(function CoverFlow({ track }: { track: Track }) {
  const next = usePlayerValue((data) => data.upNext)
  const recent = useRecent(track)
  const items: [Track, number][] = [...recent.map((t, i): [Track, number] => [t, i - recent.length]), [track, 0], ...next.slice(0, AFTER).map((t, i): [Track, number] => [t, i + 1])]

  return (
    <section className="spot-flow" aria-label="Titel">
      <div className="spot-flow-row">
        {items.map(([item, at]) => {
          const style = { '--at': at, '--far': Math.abs(at) } as CSSProperties
          const art = item.cover ? <img src={item.cover} alt="" draggable={false} /> : <NoteIcon size={40} />
          if (at <= 0) {
            return (
              <div key={`${item.uri}-${at}`} className={`spot-card${at === 0 ? ' is-current' : ''}`} style={style} aria-hidden={at !== 0}>
                {art}
              </div>
            )
          }
          return (
            <button key={`${item.uri}-${at}`} type="button" className="spot-card" style={style} title={`${item.name} – ${item.artists}`} aria-label={`Zu ${item.name} springen`} onClick={() => skipTo(item)}>
              {art}
            </button>
          )
        })}
      </div>
      <div className="spot-caption swap-in" key={track.uri}>
        <div className="spot-title">
          <h1 title={track.name}>{track.name}</h1>
          <LikeButton uri={track.uri} size={20} />
        </div>
        <p title={track.artists}>{[track.artists, track.album].filter(Boolean).join(' · ')}</p>
      </div>
      <div className="spot-dots" aria-hidden="true">
        {items.map(([item, at]) => (
          <span key={`${item.uri}-${at}`} className={at === 0 ? 'is-current' : undefined} />
        ))}
      </div>
    </section>
  )
})

/** What is on and what comes next, on a small pane of glass at the side. */
function QueueCard({ track }: { track: Track }) {
  const next = usePlayerValue((data) => data.upNext)
  const dj = usePlayback((state) => state?.contextUri === DJ_URI)
  return (
    <aside className="queue spot-queue material-thick" aria-label="Warteschlange">
      <h2>Läuft gerade</h2>
      <ul>
        <QueueRow track={track} active />
      </ul>
      {dj && <p className="queue-note">Der nächste Titel bleibt eine Überraschung.</p>}
      {next.length > 0 && (
        <>
          <h2>Als Nächstes</h2>
          <QueueList tracks={next.slice(0, 30)} className="setlist-scroll" />
        </>
      )}
    </aside>
  )
}

export function Spotlight({ clip, onClipFail }: { clip: string | null; onClipFail(): void }) {
  const settings = useSettings()
  const track = useTrack()
  const isPlaying = usePlayback((state) => state?.isPlaying ?? false)
  const djSpeaking = usePlayback((state) => state?.djSpeaking ?? false)
  const elsewhere = usePlayback((state) => (state && !state.activeHere ? state.activeDevice : null))
  const wantLyrics = settings.spotLyrics && !djSpeaking
  const lyrics = useEngineData(track && wantLyrics ? `lyrics:${track.uri}` : null, (api) => api.lyrics(track!.uri))
  const lines = wantLyrics && lyrics.status === 'ready' && lyrics.data?.synced ? lyrics.data.lines : null
  // Drawn again when the line changes, not with every tick of the position. Before the first line the
  // covers are shown, so that an intro is not an empty window.
  const index = usePositionOf((ms) => (lines ? activeIndex(lines, ms + LEAD_MS) : -1))
  if (!track) return null
  const sung = lines && index >= 0 ? lines[index].text.trim() : null

  return (
    <div className={`stage spotlight lyrics-${settings.lyricSize}${sung !== null ? ' is-singing' : ''}${REDUCED_MOTION.matches ? '' : ' is-moving'}`} data-playing={isPlaying} data-clip={clip ? '' : undefined}>
      <Backdrop cover={track.cover} clip={clip} playing={isPlaying} onClipFail={onClipFail} />
      {settings.showClock && (
        <div className="spot-clock">
          <Clock />
        </div>
      )}
      <QueueCard track={track} />
      {sung !== null ? <SungLine text={sung} index={index} /> : <CoverFlow track={track} />}
      {(djSpeaking || elsewhere) && (
        <p className="spot-status" role="status">
          {djSpeaking ? (
            <>
              <Equalizer paused={!isPlaying} /> DJ Ben spricht
            </>
          ) : (
            <>Wiedergabe auf {elsewhere}</>
          )}
        </p>
      )}
    </div>
  )
}
