// The screen behind the stage. What is playing is shown on it twice: sharp, as the picture in the
// middle, and across the whole wall in coarse, dim LED pixels.

import { useEffect, useRef, type RefObject } from 'react'
import { NoteIcon } from '../components/icons'
import { useCrossfade } from '../presence'
import { everyVisible } from '../visible'
import { LAMPS } from './lights'
import { watchShow } from './show'

/** Edge of one LED of the wall, in CSS pixels. */
const CELL_PX = 9
/** How often the wall is repainted: often enough to look like video while it moves, rarely while it stands. */
const MOVING_MS = 33
const STILL_MS = 600
/** How much of the wall one repaint replaces; the rest is what was there, so pictures fade into each other. */
const BLEND = 0.12

interface BackdropProps {
  cover: string | null
  /** The clip in the picture, while there is one; the wall shows it too. */
  video: RefObject<HTMLVideoElement | null>
  /** Whether the wall moves at all: not while paused, and not for someone who asked for less motion. */
  moving: boolean
}

/** Fills the wall it is placed in: the pixels, the grid of LEDs over them, and the brightness of it all. */
export function LedBackdrop({ cover, video, moving }: BackdropProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const dimRef = useRef<HTMLDivElement>(null)
  const image = useRef<HTMLImageElement | null>(null)

  useEffect(() => {
    if (!cover) {
      image.current = null
      return
    }
    let stale = false
    const next = new Image()
    next.onload = () => {
      if (!stale) image.current = next
    }
    next.src = cover
    return () => {
      stale = true
    }
  }, [cover])

  useEffect(() => {
    const canvas = canvasRef.current!
    const wall = canvas.parentElement!
    const ctx = canvas.getContext('2d')!
    const started = performance.now()
    const paint = (): void => {
      const cols = Math.max(8, Math.round(wall.clientWidth / CELL_PX))
      const rows = Math.max(4, Math.round(wall.clientHeight / CELL_PX))
      if (canvas.width !== cols || canvas.height !== rows) {
        canvas.width = cols
        canvas.height = rows
        // The grid of LEDs is drawn in CSS and has to match the pixels under it.
        wall.style.setProperty('--led', `${wall.clientWidth / cols}px`)
      }
      const clip = video.current && video.current.readyState >= 2 ? video.current : null
      const source = clip ?? image.current
      // Each pass only partly covers the one before, so a new picture fades in over the old.
      ctx.globalAlpha = moving ? BLEND : 1
      if (!source) {
        ctx.fillStyle = '#000'
        ctx.fillRect(0, 0, cols, rows)
        return
      }
      const width = clip ? clip.videoWidth : image.current!.naturalWidth
      const height = clip ? clip.videoHeight : image.current!.naturalHeight
      if (!width || !height) return
      // Enlarged well past the wall, so that the pixels show areas of colour, not a small copy of
      // the picture. A still cover drifts slowly; a clip moves by itself.
      const scale = Math.max(cols / width, rows / height) * (clip ? 1.15 : 1.7)
      const w = width * scale
      const h = height * scale
      const t = (performance.now() - started) / 1000
      const dx = clip || !moving ? 0 : (Math.sin(t * 0.11) * (w - cols)) / 2
      const dy = clip || !moving ? 0 : (Math.cos(t * 0.07) * (h - rows)) / 2
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(source, (cols - w) / 2 + dx, (rows - h) / 2 + dy, w, h)
    }
    paint()
    // Painted only while the window is drawn; a wall nobody sees needs no new picture.
    return everyVisible(moving ? MOVING_MS : STILL_MS, paint)
  }, [moving, video])

  useEffect(() => {
    let shown = -1
    return watchShow((frame) => {
      // Written only when it changed enough to be seen.
      if (Math.abs(frame.wall - shown) < 0.004 || !dimRef.current) return
      shown = frame.wall
      dimRef.current.style.opacity = String(1 - frame.wall)
    })
  }, [])

  return (
    <>
      <canvas ref={canvasRef} className="led-fill" aria-hidden="true" />
      <div className="led-grid" aria-hidden="true" />
      <div ref={dimRef} className="led-dim" aria-hidden="true" />
    </>
  )
}

interface PictureProps {
  cover: string | null
  /** Address of the track's video clip; it runs in place of the cover. */
  clip: string | null
  playing: boolean
  video: RefObject<HTMLVideoElement | null>
  onClipFail(): void
}

/** The picture on the wall: the cover, or the track's clip once it runs. A new cover fades in over the old. */
export function LedPicture({ cover, clip, playing, video, onClipFail }: PictureProps) {
  const layers = useCrossfade(cover, cover, 700)
  useEffect(() => {
    const el = video.current
    if (!el) return
    if (playing) void el.play().catch(() => {})
    else el.pause()
  }, [playing, clip, video])

  return (
    <div className="led-picture">
      {cover === null && <NoteIcon size={72} />}
      {layers.map((layer) => (
        <img key={layer.key} src={layer.item} alt="" draggable={false} />
      ))}
      {clip && <video key={clip} ref={video} src={clip} muted loop playsInline preload="auto" disablePictureInPicture onCanPlay={(e) => (e.currentTarget.dataset.ready = '')} onError={onClipFail} />}
    </div>
  )
}

/** The bar the lamps hang from, across the top of the stage. */
export function Truss() {
  return (
    <div className="truss" aria-hidden="true">
      {Array.from({ length: LAMPS }, (_, i) => (
        <i key={i} style={{ left: `${((i + 0.5) / LAMPS) * 100}%` }} />
      ))}
    </div>
  )
}
