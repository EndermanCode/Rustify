// Full-window view, built like a concert stage: what is playing on a screen with its lyrics, the queue
// as a setlist, lamps above. It is a sheet that rises from the dock and can be dragged back down.

import { memo, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { activeIndex } from '../../core/lrc'
import { DJ_URI, type Lyrics, type Track } from '../../core/protocol'
import { keyed } from '../../core/share'
import { project, rubberband, SPRINGS, velocityOf } from '../../core/spring'
import { Clock } from '../components/Clock'
import { NoteIcon } from '../components/icons'
import { LikeButton } from '../components/LikeButton'
import { Equalizer, smallArt, Thumb, useTrackMenu } from '../components/lists'
import { useMenu } from '../components/Menu'
import { aheadOnHover } from '../data'
import { REDUCED_MOTION, SpringValue } from '../motion'
import { routeForUri, useNav } from '../nav'
import { play, seek, skipTo, useEngineData, useIsPending, usePlayback, usePlayerValue, usePositionOf, useTrack } from '../player'
import { useCrossfade } from '../presence'
import { pressQueueRow, shiftOf, useDropZone } from '../queueDrag'
import { useSettings } from '../settings'
import { LedBackdrop, LedPicture } from '../stage/LedWall'
import { Spotlight } from '../stage/Spotlight'

// Lines light up slightly early so the eye arrives before the voice.
const LEAD_MS = 180

/**
 * The lyrics, with the line being sung in the middle. It follows the playback position by itself and
 * is drawn again when the line changes, not with every tick of the position.
 * @param none what to say when there are no lyrics, if not the usual sentence
 */
export function LyricsView({ lyrics, none }: { lyrics: Lyrics | null | 'loading'; none?: string }) {
  const listRef = useRef<HTMLOListElement>(null)
  const [offset, setOffset] = useState(0)
  const synced = lyrics !== 'loading' && lyrics?.synced ? lyrics.lines : null
  const index = usePositionOf((ms) => (synced ? activeIndex(synced, ms + LEAD_MS) : -1))

  // Measured again whenever the lines break differently, as they do in a window of another size.
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const measure = (): void => {
      const el = list.children[Math.max(index, 0)] as HTMLElement | undefined
      setOffset(el ? el.offsetTop + el.offsetHeight / 2 : 0)
    }
    measure()
    // Reaching a line with Tab has the browser scroll to it. The next line brings things back to the middle.
    list.parentElement!.scrollTop = 0
    const resized = new ResizeObserver(measure)
    resized.observe(list)
    return () => resized.disconnect()
  }, [index, synced])

  if (lyrics === 'loading') return <section className="lyrics" aria-label="Lyrics" />
  if (!lyrics) {
    return (
      <section className="lyrics lyrics-empty" aria-label="Lyrics">
        <p>{none ?? 'Für diesen Titel gibt es keine Lyrics.'}</p>
      </section>
    )
  }
  if (!synced) {
    return (
      <section className="lyrics lyrics-plain" aria-label="Lyrics">
        <p>{lyrics.lines.map((l) => l.text).join('\n')}</p>
      </section>
    )
  }
  return (
    <section className="lyrics lyrics-synced" aria-label="Lyrics">
      <ol ref={listRef} style={{ transform: `translate3d(0, ${-offset}px, 0)` }}>
        {synced.map((line, i) => {
          const distance = Math.min(Math.abs(i - index), 6)
          return (
            <li key={`${line.t}-${i}`} className={i === index ? 'is-active' : i < index ? 'is-past' : undefined} data-distance={distance}>
              <button type="button" tabIndex={distance <= 4 ? 0 : -1} onClick={() => seek(line.t)}>
                {line.text || '♪'}
              </button>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

/**
 * One entry of the queue. A click on one that is still to come jumps ahead to it, and it can be dragged
 * to another place in the queue; `active` marks the track that is playing, which has nowhere to jump to.
 * @param shift how far it moves aside while something is dragged over the list
 * @param lifted it is the one being dragged, and only its place is to be seen
 */
export const QueueRow = memo(function QueueRow({ track, active, shift = 0, lifted }: { track: Track; active?: boolean; shift?: number; lifted?: boolean }) {
  const menu = useMenu()
  const trackMenu = useTrackMenu()
  const waiting = useIsPending(active ? null : track.uri)
  const content = (
    <>
      <Thumb src={smallArt(track.cover, track.thumb)} />
      <span className="row-text">
        <span className="row-title">{track.name}</span>
        <span className="row-sub">{track.artists}</span>
      </span>
      {waiting && <span className="spinner" role="status" aria-label="Lädt" />}
    </>
  )
  return (
    <li
      className={`${active ? 'is-active' : ''}${lifted ? ' is-lifted' : ''}` || undefined}
      style={shift ? { transform: `translate3d(0, ${shift}px, 0)` } : undefined}
      onContextMenu={(e) => menu.openAt(e, trackMenu(track, () => play({ contextUri: track.uri })))}
      onPointerDown={active ? undefined : (e) => pressQueueRow(e, track)}
    >
      {active ? (
        <div className="queue-row">{content}</div>
      ) : (
        <button type="button" className="queue-row" title="Zu diesem Titel springen – zum Umsortieren ziehen" aria-label={`Zu ${track.name} springen`} onClick={() => skipTo(track)}>
          {content}
        </button>
      )}
    </li>
  )
})

/**
 * What comes next, as a list whose entries can be dragged into another order and into which tracks
 * can be dragged from elsewhere.
 * @param scroller selector of what scrolls the list, if not the list itself
 */
export function QueueList({ tracks, className, scroller }: { tracks: Track[]; className?: string; scroller?: string }) {
  const ref = useRef<HTMLUListElement>(null)
  const view = useDropZone(ref, scroller)
  return (
    <ul ref={ref} className={`queue-drop${view ? ` is-arranging is-${view.kind}` : ''}${className ? ` ${className}` : ''}`} style={view?.kind === 'insert' ? { marginBottom: view.rowHeight } : undefined}>
      {keyed(tracks).map(([key, track], i) => (
        <QueueRow key={key} track={track} shift={shiftOf(view, i)} lifted={view?.kind === 'move' && view.from === i} />
      ))}
    </ul>
  )
}

/** The cover with its glow. A new cover fades in over the previous one. */
export function Cover({ src }: { src: string | null }) {
  const layers = useCrossfade(src, src, 700)
  return (
    <div className="cover-figure">
      {layers.map((layer) => (
        <img key={layer.key} className="art-glow" src={layer.item} alt="" aria-hidden="true" draggable={false} />
      ))}
      <div className="cover-art">
        {src === null && <NoteIcon size={72} />}
        {layers.map((layer) => (
          <img key={layer.key} src={layer.item} alt="" draggable={false} />
        ))}
      </div>
    </div>
  )
}

/** A name under the title that leads to the page of what it names; plain text while there is no page to go to. */
function PageLink({ uri, label, children }: { uri?: string; label: string; children: string }) {
  const { open } = useNav()
  if (!uri || !routeForUri(uri)) {
    return (
      <span className="lower-link" title={children}>
        {children}
      </span>
    )
  }
  return (
    <button type="button" className="lower-link" title={children} aria-label={`${label}: ${children}`} onClick={() => open(uri)} {...aheadOnHover(uri)}>
      {children}
    </button>
  )
}

interface StageProps {
  /** Address of the track's video clip, if it has one and clips are wanted. */
  clip: string | null
  onClipFail(): void
}

/** The queue beside the screen: what is on, and what comes after it. */
function Setlist({ track }: { track: Track }) {
  const next = usePlayerValue((data) => data.upNext)
  const dj = usePlayback((state) => state?.contextUri === DJ_URI)
  return (
    <aside className="queue setlist" aria-label="Warteschlange">
      <h2>Auf der Bühne</h2>
      <ul>
        <QueueRow track={track} active />
      </ul>
      {dj && <p className="queue-note">Der nächste Titel bleibt eine Überraschung.</p>}
      {next.length > 0 && (
        <>
          <h2>Setlist</h2>
          <QueueList tracks={next.slice(0, 50)} className="setlist-scroll" />
        </>
      )}
    </aside>
  )
}

/**
 * The stage: a screen showing what is playing and its lyrics, with the setlist beside it.
 */
function Stage({ clip, onClipFail }: StageProps) {
  const settings = useSettings()
  const track = useTrack()
  const isPlaying = usePlayback((state) => state?.isPlaying ?? false)
  const djSpeaking = usePlayback((state) => state?.djSpeaking ?? false)
  const elsewhere = usePlayback((state) => (state && !state.activeHere ? state.activeDevice : null))
  // What the DJ says has no lyrics to look up.
  const lyrics = useEngineData(track && !djSpeaking ? `lyrics:${track.uri}` : null, (api) => api.lyrics(track!.uri))
  const video = useRef<HTMLVideoElement>(null)
  if (!track) return null

  return (
    <div className={`stage lyrics-${settings.lyricSize}${settings.showClock ? '' : ' no-clock'}${clip ? ' has-clip' : ''}`} data-playing={isPlaying}>
      <div className="stage-venue" aria-hidden="true" />
      <div className="led-wall">
        <LedBackdrop cover={track.cover} video={video} moving={isPlaying && !REDUCED_MOTION.matches} />
        <Setlist track={track} />
        <section className="now" aria-label="Aktueller Titel">
          <LedPicture cover={track.cover} clip={clip} playing={isPlaying} video={video} onClipFail={onClipFail} />
          <div className="lower-third swap-in" key={track.uri}>
            {djSpeaking && (
              <p className="lower-dj" role="status">
                <Equalizer paused={!isPlaying} /> DJ Ben spricht
              </p>
            )}
            <div className="lower-title">
              <h1 title={track.name}>{track.name}</h1>
              <LikeButton uri={track.uri} size={22} />
            </div>
            {track.artists && (
              <p className="lower-line">
                <PageLink uri={track.artistUri} label="Zum Künstler">
                  {track.artists}
                </PageLink>
              </p>
            )}
            {track.album && (
              <p className="lower-line lower-album">
                <PageLink uri={track.albumUri} label="Zum Album">
                  {track.album}
                </PageLink>
              </p>
            )}
            {elsewhere && <p className="lower-device">Wiedergabe auf {elsewhere}</p>}
          </div>
        </section>
        {settings.showClock && <Clock />}
        <LyricsView lyrics={djSpeaking ? null : lyrics.status === 'ready' ? lyrics.data : lyrics.status === 'loading' ? 'loading' : null} none={djSpeaking ? 'DJ Ben spricht gerade.' : undefined} />
      </div>
    </div>
  )
}

/** What lies behind the sheet and follows its movement: see `--sheet` in the styles. */
const RECEDING = '.shell, .dock'
const HYSTERESIS_PX = 8
/** Fraction of the height the projected end point must pass for a release to dismiss the sheet. */
const DISMISS_AT = 0.4
/** Releases faster than this (px/s) count as a flick and get a little bounce. */
const FLICK = 500

interface SheetProps {
  open: boolean
  onClose(): void
  children: ReactNode
}

/** The sheet's whole way is from 0 to 1; on a large window this much of it is less than a pixel. */
const SHEET_PRECISION = 0.0004

/**
 * Slides up over the window. Its position is `closed` from 0 (covering the window) to 1 (below it),
 * driven by a spring so it can be caught and thrown at any moment.
 */
function Sheet({ open, onClose, children }: SheetProps) {
  const ref = useRef<HTMLElement>(null)
  const [resting, setResting] = useState(open ? 'open' : 'closed')
  const handoff = useRef<number | undefined>(undefined)
  const drag = useRef<{ startY: number; startClosed: number; active: boolean; samples: [number, number][] } | null>(null)

  // What recedes as the sheet rises. They are told directly: a value set on the whole document would
  // have every element in it worked out again on each frame of the movement.
  const behind = useRef<HTMLElement[]>([])
  const spring = useRef<SpringValue>(null)
  spring.current ??= new SpringValue(
    open ? 0 : 1,
    (closed) => {
      if (ref.current) ref.current.style.transform = `translate3d(0, ${closed * 100}%, 0)`
      if (!behind.current.every((el) => el.isConnected) || behind.current.length === 0) behind.current = [...document.querySelectorAll<HTMLElement>(RECEDING)]
      const risen = String(Math.min(1, Math.max(0, 1 - closed)))
      for (const el of behind.current) el.style.setProperty('--sheet', risen)
    },
    SHEET_PRECISION
  )

  useLayoutEffect(() => {
    const value = spring.current!
    const velocity = handoff.current
    handoff.current = undefined
    if (!value.animating && value.x === (open ? 0 : 1)) {
      value.set(value.x)
      setResting(open ? 'open' : 'closed')
      return
    }
    setResting('moving')
    const height = ref.current?.offsetHeight || innerHeight
    value.to(open ? 0 : 1, velocity !== undefined && Math.abs(velocity * height) > FLICK ? SPRINGS.flick : SPRINGS.smooth, {
      velocity,
      onRest: () => setResting(open ? 'open' : 'closed')
    })
  }, [open])

  useEffect(
    () => () => {
      spring.current?.stop()
      for (const el of document.querySelectorAll<HTMLElement>(RECEDING)) el.style.removeProperty('--sheet')
    },
    []
  )

  const onPointerDown = (e: PointerEvent<HTMLElement>): void => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button, a, input, [role="slider"], .lyrics-plain, .setlist-scroll')) return
    drag.current = { startY: e.clientY, startClosed: spring.current!.x, active: false, samples: [[e.clientY, e.timeStamp]] }
  }
  const onPointerMove = (e: PointerEvent<HTMLElement>): void => {
    const d = drag.current
    if (!d) return
    const dy = e.clientY - d.startY
    if (!d.active) {
      if (Math.abs(dy) < HYSTERESIS_PX) return
      d.active = true
      // Measure from here so the sheet does not jump by the distance already travelled.
      d.startY = e.clientY
      d.startClosed = spring.current!.x
      e.currentTarget.setPointerCapture(e.pointerId)
      setResting('moving')
      return
    }
    d.samples.push([e.clientY, e.timeStamp])
    if (d.samples.length > 8) d.samples.shift()
    const height = e.currentTarget.offsetHeight
    const closed = d.startClosed + dy / height
    // Pulled above its resting place the sheet follows less and less.
    spring.current!.set(closed < 0 ? rubberband(closed * height, height) / height : closed)
  }
  const onPointerUp = (e: PointerEvent<HTMLElement>): void => {
    const d = drag.current
    drag.current = null
    if (!d?.active) return
    const height = e.currentTarget.offsetHeight
    const pxPerSecond = velocityOf(d.samples, e.timeStamp)
    const velocity = pxPerSecond / height
    // Decide by where the throw is heading, not by where the hand let go.
    const dismiss = spring.current!.x + project(pxPerSecond) / height > DISMISS_AT
    if (dismiss) {
      handoff.current = velocity
      onClose()
    } else {
      spring.current!.to(0, Math.abs(pxPerSecond) > FLICK ? SPRINGS.flick : SPRINGS.smooth, { velocity, onRest: () => setResting('open') })
    }
  }

  return (
    <main ref={ref} className="sheet" data-state={resting} inert={!open} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
      {resting !== 'closed' && children}
    </main>
  )
}

export function NowPlaying({ open, onClose, ...stage }: { open: boolean; onClose(): void } & StageProps) {
  const layout = useSettings().stageLayout
  return (
    <Sheet open={open} onClose={onClose}>
      {layout === 'spotlight' ? <Spotlight {...stage} /> : <Stage {...stage} />}
    </Sheet>
  )
}
