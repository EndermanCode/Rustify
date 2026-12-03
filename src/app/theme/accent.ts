import { pickPalette, type Rgb } from '../../core/accent'

/** Sets the accent colour used across the UI; null restores the neutral default from tokens.css. */
export function applyAccent(rgb: Rgb | null): void {
  const root = document.documentElement.style
  if (rgb) root.setProperty('--accent', `${rgb.r} ${rgb.g} ${rgb.b}`)
  else root.removeProperty('--accent')
}

/** Palettes already worked out. A cover comes round again whenever its track or album does. */
const known = new Map<string, Promise<Rgb[] | null>>()
const KNOWN_AT_MOST = 60

/** The colours of a cover image, the dominant one first; null if the image cannot be read. */
export function paletteOf(coverUrl: string): Promise<Rgb[] | null> {
  let palette = known.get(coverUrl)
  if (!palette) {
    palette = readPalette(coverUrl)
    if (known.size >= KNOWN_AT_MOST) known.delete(known.keys().next().value!)
    known.set(coverUrl, palette)
    // A picture that could not be read this time may be readable the next.
    void palette.then((colors) => colors === null && known.delete(coverUrl))
  }
  return palette
}

function readPalette(coverUrl: string): Promise<Rgb[] | null> {
  return new Promise((resolve) => {
    const image = new Image()
    // Needed to read pixels of an image from Spotify's image host.
    image.crossOrigin = 'anonymous'
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 48
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!
        ctx.drawImage(image, 0, 0, 48, 48)
        resolve(pickPalette(ctx.getImageData(0, 0, 48, 48).data))
      } catch {
        resolve(null)
      }
    }
    image.onerror = () => resolve(null)
    image.src = coverUrl
  })
}
