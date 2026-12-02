// Full-window view, built like a concert stage: what is playing on a screen with its lyrics, the queue
// as a setlist, lamps above. It is a sheet that rises from the dock and can be dragged back down.

import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { activeIndex } from '../../core/lrc'
import { DJ_URI, upcoming, type Lyrics, type PlayerState, type Track } from '../../core/protocol'
import { project, rubberband, SPRINGS, velocityOf } from '../../core/spring'
import { Clock } from '../components/Clock'
import { NoteIcon } from '../components/icons'
import { LikeButton } from '../components/LikeButton'
import { Equalizer, Thumb, useTrackMenu } from '../components/lists'
import { useMenu } from '../components/Menu'
import { aheadOnHover } from '../data'
import { REDUCED_MOTION, SpringValue } from '../motion'
import { routeForUri, useNav } from '../nav'
import { useEngineData, usePlayer } from '../player'
import { useCrossfade } from '../presence'
import { updateSettings, useSettings } from '../settings'
import { LedBackdrop, LedPicture, Truss } from '../stage/LedWall'
import { StageLights } from '../stage/StageLights'

// Lines light up slightly early so the eye arrives before the voice.
const LEAD_MS = 180

/** @param none what to say when there are no lyrics, if not the usual sentence */
export function LyricsView({ lyrics, position, none }: { lyrics: Lyrics | null | 'loading'; position: number; none?: string }) {
  const { run } = usePlayer()
  const listRef = useRef<HTMLOListElement>(null)
  const [offset, setOffset] = useState(0)
  const synced = lyrics !== 'loading' && lyrics?.synced ? lyrics.lines : null
  const index = synced ? activeIndex(synced, position + LEAD_MS) : -1

  useLayoutEffect(() => {
    const el = listRef.current?.children[Math.max(index, 0)] as HTMLElement | undefined
    setOffset(el ? el.offsetTop + el.offsetHeight / 2 : 0)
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
              <button type="button" tabIndex={distance <= 4 ? 0 : -1} onClick={() => run((api) => api.seek(line.t))}>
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
 * One entry of the queue. A click on one that is still to come jumps ahead to it; `active` marks the
 * track that is playing, which has nowhere to jump to.
 */
export function QueueRow({ track, active }: { track: Track; active?: boolean }) {
  const { play, skipTo, pending } = usePlayer()
  const menu = useMenu()
  const trackMenu = useTrackMenu()
  const waiting = !active && pending === track.uri
  const content = (
    <>
      <Thumb src={track.cover} />
      <span className="row-text">
        <span className="row-title">{track.name}</span>
        <span className="row-sub">{track.artists}</span>
      </span>
      {waiting && <span className="spinner" role="status" aria-label="Lädt" />}
    </>
  )
  return (
    <li className={active ? 'is-active' : undefined} onContextMenu={(e) => menu.openAt(e, trackMenu(track, () => play({ contextUri: track.uri })))}>
      {active ? (
        <div className="queue-row">{content}</div>
      ) : (
        <button type="button" className="queue-row" title="Zu diesem Titel springen" aria-label={`Zu ${track.name} springen`} onClick={() => skipTo(track)}>
          {content}
        </button>
      )}
    </li>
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
  state: PlayerState
  position: number
  /** Address of the track's video clip, if it has one and clips are wanted. */
  clip: string | null
  onClipFail(): void
}

/** Turns the light show on and off without leaving Now Playing. The choice is kept like any other setting. */
function ShowSwitch() {
  const { lightShow } = useSettings()
  const { notify } = usePlayer()
  return (
    <button
      type="button"
      className="show-switch"
      role="switch"
      aria-checked={lightShow !== 'off'}
      onClick={() => {
        if (!updateSettings({ lightShow: lightShow === 'off' ? 'full' : 'off' })) notify('Das konnte nicht gespeichert werden.')
      }}
    >
      Lichtshow
      <span className="switch" aria-hidden="true" />
    </button>
  )
}

/**
 * The stage: a screen showing what is playing and its lyrics, the setlist beside it, a truss of lamps
 * above and their light over everything.
 */
function Stage({ state, position, clip, onClipFail }: StageProps) {
  const settings = useSettings()
  const track = state.track!
  // What the DJ says has no lyrics to look up.
  const lyrics = useEngineData(state.djSpeaking ? null : `lyrics:${track.uri}`, (api) => api.lyrics(track.uri))
  // A track whose title has not arrived yet would be an empty row; it joins the list once it has one.
  const next = upcoming(state).filter((t) => t.name)
  const video = useRef<HTMLVideoElement>(null)

  return (
    <div className={`stage lyrics-${settings.lyricSize}${settings.showClock ? '' : ' no-clock'}${clip ? ' has-clip' : ''}`} data-playing={state.isPlaying}>
      <div className="stage-venue" aria-hidden="true" />
      <Truss />
      <div className="led-wall">
        <LedBackdrop cover={track.cover} video={video} moving={state.isPlaying && !REDUCED_MOTION.matches} />
        <aside className="queue setlist" aria-label="Warteschlange">
          <h2>Auf der Bühne</h2>
          <ul>
            <QueueRow track={track} active />
          </ul>
          {state.contextUri === DJ_URI && <p className="queue-note">Der nächste Titel bleibt eine Überraschung.</p>}
          {next.length > 0 && (
            <>
              <h2>Setlist</h2>
              <ul className="setlist-scroll">
                {next.slice(0, 50).map((t, i) => (
                  <QueueRow key={`${t.uid ?? t.uri}-${i}`} track={t} />
                ))}
              </ul>
            </>
          )}
        </aside>
        <section className="now" aria-label="Aktueller Titel">
          <LedPicture cover={track.cover} clip={clip} playing={state.isPlaying} video={video} onClipFail={onClipFail} />
          <div className="lower-third swap-in" key={track.uri}>
            {state.djSpeaking && (
              <p className="lower-dj" role="status">
                <Equalizer paused={!state.isPlaying} /> DJ Ben spricht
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
            {!state.activeHere && state.activeDevice && <p className="lower-device">Wiedergabe auf {state.activeDevice}</p>}
          </div>
        </section>
        {settings.showClock && <Clock />}
        <LyricsView lyrics={state.djSpeaking ? null : lyrics.status === 'ready' ? lyrics.data : lyrics.status === 'loading' ? 'loading' : null} position={position} none={state.djSpeaking ? 'DJ Ben spricht gerade.' : undefined} />
      </div>
      {settings.lightShow !== 'off' && <StageLights />}
      <ShowSwitch />
    </div>
  )
}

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

/**
 * Slides up over the window. Its position is `closed` from 0 (covering the window) to 1 (below it),
 * driven by a spring so it can be caught and thrown at any moment.
 */
function Sheet({ open, onClose, children }: SheetProps) {
  const ref = useRef<HTMLElement>(null)
  const [resting, setResting] = useState(open ? 'open' : 'closed')
  const handoff = useRef<number | undefined>(undefined)
  const drag = useRef<{ startY: number; startClosed: number; active: boolean; samples: [number, number][] } | null>(null)

  const spring = useRef<SpringValue>(null)
  spring.current ??= new SpringValue(open ? 0 : 1, (closed) => {
    if (ref.current) ref.current.style.transform = `translate3d(0, ${closed * 100}%, 0)`
    // Everything behind the sheet recedes as it rises.
    document.documentElement.style.setProperty('--sheet', String(Math.min(1, Math.max(0, 1 - closed))))
  })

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
      document.documentElement.style.removeProperty('--sheet')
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
  return (
    <Sheet open={open} onClose={onClose}>
      <Stage {...stage} />
    </Sheet>
  )
}
