import { pickAccent, type Rgb } from '../../core/accent'

/** Sets the accent colour used across the UI; null restores the neutral default from tokens.css. */
export function applyAccent(rgb: Rgb | null): void {
  const root = document.documentElement.style
  if (rgb) root.setProperty('--accent', `${rgb.r} ${rgb.g} ${rgb.b}`)
  else root.removeProperty('--accent')
}

/** Derives the accent colour from a cover image; null if the image cannot be read. */
export function accentOf(coverUrl: string): Promise<Rgb | null> {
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
        resolve(pickAccent(ctx.getImageData(0, 0, 48, 48).data))
      } catch {
        resolve(null)
      }
    }
    image.onerror = () => resolve(null)
    image.src = coverUrl
  })
}
