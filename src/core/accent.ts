export interface Rgb {
  r: number
  g: number
  b: number
}

const NEUTRAL: Rgb = { r: 232, g: 232, b: 240 }
const HUE_BINS = 12

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255
  g /= 255
  b /= 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  if (d === 0) return [0, 0, l]
  const s = d / (1 - Math.abs(2 * l - 1))
  let h: number
  if (max === r) h = ((g - b) / d) % 6
  else if (max === g) h = (b - r) / d + 2
  else h = (r - g) / d + 4
  return [(h * 60 + 360) % 360, s, l]
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  const [r, g, b] =
    h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x]
  return {
    r: Math.round((r + m) * 255),
    g: Math.round((g + m) * 255),
    b: Math.round((b + m) * 255)
  }
}

/**
 * Picks the dominant vivid hue of an image and returns it at a lightness that
 * stays readable on a dark backdrop. Greyscale images yield a neutral off-white.
 * @param pixels RGBA bytes, 4 per pixel
 */
export function pickAccent(pixels: ArrayLike<number>): Rgb {
  const weight = new Array<number>(HUE_BINS).fill(0)
  const sumX = new Array<number>(HUE_BINS).fill(0)
  const sumY = new Array<number>(HUE_BINS).fill(0)
  const sumS = new Array<number>(HUE_BINS).fill(0)
  let total = 0
  const count = Math.floor(pixels.length / 4)

  for (let i = 0; i < count; i++) {
    const [h, s, l] = rgbToHsl(pixels[i * 4], pixels[i * 4 + 1], pixels[i * 4 + 2])
    // Near-black, near-white and grey pixels carry no usable hue.
    const w = s * (1 - Math.abs(2 * l - 1))
    if (w < 0.08) continue
    const bin = Math.floor(h / (360 / HUE_BINS)) % HUE_BINS
    const rad = (h * Math.PI) / 180
    weight[bin] += w
    sumX[bin] += Math.cos(rad) * w
    sumY[bin] += Math.sin(rad) * w
    sumS[bin] += s * w
    total += w
  }

  if (count === 0 || total / count < 0.02) return NEUTRAL

  let best = 0
  for (let i = 1; i < HUE_BINS; i++) if (weight[i] > weight[best]) best = i

  const hue = ((Math.atan2(sumY[best], sumX[best]) * 180) / Math.PI + 360) % 360
  const sat = Math.min(0.95, Math.max(0.6, sumS[best] / weight[best]))
  return hslToRgb(hue, sat, 0.66)
}
