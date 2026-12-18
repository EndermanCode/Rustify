// A picture softened once, instead of with every frame.
//
// A CSS `filter: blur()` on a picture that fills the window is worked out again by the GPU whenever
// anything over it or in it changes: each step of an animation, each frame of a clip, each tick of the
// progress bar in front of it. Blurred, a picture has no detail left anyway, so it is drawn here into a
// small canvas, blurred there once, and the canvas is stretched over its place. Stretching a few hundred
// pixels costs the GPU next to nothing, and moving or fading the canvas does not soften it again.

import { useEffect, useRef } from 'react'

interface Props {
  src: string
  /** Radius of the softening as it should look on screen, in CSS pixels. */
  blur: number
  /** Further filters after the blur, as in CSS, e.g. `saturate(1.6) brightness(0.36)`. */
  tone?: string
  className?: string
}

/** Canvas pixels per blur radius: enough that the stretched picture shows no steps. */
const PX_PER_BLUR = 3
const MIN_PX = 32
const MAX_PX = 640

/** Fills its place like an `<img>` with `object-fit: cover`. */
export function SoftImage({ src, blur, tone = '', className }: Props) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current!
    let image: HTMLImageElement | null = null
    /** Width on screen the canvas was last drawn for; 0 before the first time. */
    let drawnFor = 0

    const draw = (): void => {
      if (!image || !image.naturalWidth || !image.naturalHeight) return
      // The size in the layout, before any transform: the blur, like a CSS filter, is in those pixels.
      const boxW = Math.max(1, canvas.offsetWidth)
      const boxH = Math.max(1, canvas.offsetHeight)
      // The canvas keeps the picture's shape; `object-fit: cover` stretches it over the box.
      const aspect = image.naturalWidth / image.naturalHeight
      const shown = Math.max(boxW, boxH * aspect)
      // A much larger or smaller window needs another number of pixels; small changes keep the picture there is.
      if (drawnFor && shown / drawnFor > 0.75 && shown / drawnFor < 1.33) return
      drawnFor = shown
      const width = Math.round(Math.min(MAX_PX, Math.max(MIN_PX, (shown / Math.max(1, blur)) * PX_PER_BLUR)))
      const height = Math.max(1, Math.round(width / aspect))
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      const radius = (blur * width) / shown
      // Drawn a little past the edges, so that the blur does not pull transparency in from outside.
      const pad = radius * 2
      ctx.filter = `blur(${radius}px) ${tone}`
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(image, -pad, -pad, width + 2 * pad, height + 2 * pad)
    }

    let stale = false
    const next = new Image()
    next.decoding = 'async'
    next.onload = () => {
      if (stale) return
      image = next
      draw()
    }
    next.src = src

    const resized = new ResizeObserver(draw)
    resized.observe(canvas)
    return () => {
      stale = true
      resized.disconnect()
    }
  }, [src, blur, tone])

  return <canvas ref={ref} className={className} aria-hidden="true" />
}

