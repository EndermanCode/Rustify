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

/** Hues closer together than this read as the same colour of light. */
const MIN_HUE_APART = 45
/** A second colour has to cover at least this share of what the main one covers. */
const MIN_SHARE = 0.12
const LIGHTNESS = 0.66

const hueDistance = (a: number, b: number): number => Math.abs(((a - b + 540) % 360) - 180)

/**
 * Picks up to three vivid hues of an image, the dominant one first, at a lightness that stays readable
 * on a dark backdrop. An image with fewer colours gets neighbours of its main one; a greyscale image
 * yields a neutral off-white with a warm and a cool white beside it.
 * @param pixels RGBA bytes, 4 per pixel
 */
export function pickPalette(pixels: ArrayLike<number>): [Rgb, Rgb, Rgb] {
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

  if (count === 0 || total / count < 0.02) return [NEUTRAL, { r: 255, g: 214, b: 170 }, { r: 176, g: 204, b: 255 }]

  const order = weight.map((_, i) => i).sort((a, b) => weight[b] - weight[a])
  const picked: { hue: number; sat: number }[] = []
  for (const bin of order) {
    if (picked.length === 3 || weight[bin] < weight[order[0]] * MIN_SHARE) break
    const hue = ((Math.atan2(sumY[bin], sumX[bin]) * 180) / Math.PI + 360) % 360
    if (picked.some((p) => hueDistance(p.hue, hue) < MIN_HUE_APART)) continue
    picked.push({ hue, sat: Math.min(0.95, Math.max(0.6, sumS[bin] / weight[bin])) })
  }
  // One colour alone makes a flat stage; its neighbours on the colour wheel go with it.
  for (const shift of [40, -40]) {
    const hue = (picked[0].hue + shift + 360) % 360
    if (picked.length < 3 && picked.every((p) => hueDistance(p.hue, hue) >= MIN_HUE_APART / 2)) picked.push({ hue, sat: picked[0].sat })
  }
  const [a, b, c] = picked.map((p) => hslToRgb(p.hue, p.sat, LIGHTNESS))
  return [a, b, c]
}

/** The dominant vivid hue of an image; see `pickPalette`. */
export const pickAccent = (pixels: ArrayLike<number>): Rgb => pickPalette(pixels)[0]
