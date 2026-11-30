// Draws the light of the show. There is one canvas for the whole life of the window: it is made and its
// program compiled once, and the stage view only puts it in place and takes it out again.

import { FIXTURES, type RigFrame } from '../../core/rig'
import { note } from '../../platform/log'
import { FRAGMENT, VERTEX } from './shader'
import { watchShow, type Scene } from './show'

/** Where things are on the stage, as fractions of its width and height. */
export interface Layout {
  /** Height of the lamps on the truss. */
  truss: number
  /** Height of the front edge of the floor. */
  floor: number
  /** Left, top, right, bottom of the screen and of the picture on it. */
  wall: [number, number, number, number]
  picture: [number, number, number, number]
}

/** Canvas pixels per CSS pixel. Light is soft; half the resolution is not seen but is a quarter of the work. */
const SCALES = [0.5, 0.35, 0.25]
/** A still picture is redrawn this often, in case something around it changed. */
const STILL_MS = 250
/** Frames slower than this, over a stretch of them, mean the graphics cannot keep up. */
const SLOW_MS = 24
const SLOW_STRETCH = 90
/** After this long of a running show, how smoothly it ran is written to the log, once. */
const REPORT_AFTER_MS = 20_000

const UNIFORMS = ['uRes', 'uTime', 'uTruss', 'uFloor', 'uWall', 'uPicture', 'uBeam', 'uColor', 'uWash', 'uFloorGlow', 'uHouse'] as const
type Uniforms = Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>

const canvas = document.createElement('canvas')
canvas.className = 'lights-canvas'
let gl: WebGL2RenderingContext | null = null
let uniforms: Uniforms | null = null
/** Whether drawing is possible at all; false after it was tried and failed, or was given up as too slow. */
let usable: boolean | undefined
let lost = false
let scale = 0
let layout: Layout = { truss: 0.1, floor: 0.88, wall: [0, 0, 0, 0], picture: [0, 0, 0, 0] }
let sinceDraw = Infinity
let slowFrames = 0
let ranMs = 0
let ranFrames = 0
let reported = false
let onFlat: ((flat: boolean) => void) | undefined

function compile(context: WebGL2RenderingContext): Uniforms | null {
  const program = context.createProgram()
  for (const [type, source] of [
    [context.VERTEX_SHADER, VERTEX],
    [context.FRAGMENT_SHADER, FRAGMENT]
  ] as const) {
    const shader = context.createShader(type)
    if (!shader) return null
    context.shaderSource(shader, source)
    context.compileShader(shader)
    context.attachShader(program, shader)
  }
  context.linkProgram(program)
  if (!context.getProgramParameter(program, context.LINK_STATUS)) {
    console.warn('Stage lights:', context.getProgramInfoLog(program))
    return null
  }
  context.useProgram(program)
  // WebGL 2 wants a vertex array bound, even one with nothing in it.
  context.bindVertexArray(context.createVertexArray())
  return Object.fromEntries(UNIFORMS.map((name) => [name, context.getUniformLocation(program, name)])) as Uniforms
}

function start(): boolean {
  if (usable !== undefined) return usable
  gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' })
  uniforms = gl && compile(gl)
  usable = uniforms !== null
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault()
    lost = true
  })
  canvas.addEventListener('webglcontextrestored', () => {
    uniforms = gl && compile(gl)
    lost = uniforms === null
    sinceDraw = Infinity
  })
  return usable
}

function fit(): void {
  const width = Math.max(1, Math.round(canvas.clientWidth * SCALES[scale]))
  const height = Math.max(1, Math.round(canvas.clientHeight * SCALES[scale]))
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
}

function draw(frame: RigFrame, scene: Scene, dt: number): void {
  if (!gl || !uniforms || lost) return
  const moving = scene.playing && scene.show !== 'off' && scene.show !== 'still'
  sinceDraw += dt
  if (!moving && sinceDraw < STILL_MS) return
  sinceDraw = 0

  if (moving) {
    ranMs += dt
    ranFrames++
    if (!reported && ranMs > REPORT_AFTER_MS) {
      reported = true
      note('lights', { framesPerSecond: Math.round((ranFrames / ranMs) * 1000), scale: SCALES[scale], canvas: `${canvas.width}x${canvas.height}` })
    }
    slowFrames = dt > SLOW_MS ? slowFrames + 1 : Math.max(0, slowFrames - 2)
    if (slowFrames > SLOW_STRETCH) {
      slowFrames = 0
      if (scale < SCALES.length - 1) {
        scale++
        note('lights: too slow, drawing coarser', { scale: SCALES[scale] })
      } else {
        // Not even the coarsest picture runs smoothly: a still one made of gradients takes its place.
        note('lights: too slow at any size, giving up')
        usable = false
        uniforms = null
        canvas.remove()
        onFlat?.(true)
        return
      }
    }
  }

  fit()
  gl.viewport(0, 0, canvas.width, canvas.height)
  gl.uniform2f(uniforms.uRes, canvas.width, canvas.height)
  gl.uniform1f(uniforms.uTime, frame.drift)
  gl.uniform1f(uniforms.uTruss, layout.truss)
  gl.uniform1f(uniforms.uFloor, layout.floor)
  gl.uniform4fv(uniforms.uWall, layout.wall)
  gl.uniform4fv(uniforms.uPicture, layout.picture)
  gl.uniform4fv(uniforms.uBeam, frame.beams)
  gl.uniform3fv(uniforms.uColor, frame.colors)
  gl.uniform1f(uniforms.uWash, frame.wash)
  gl.uniform1f(uniforms.uFloorGlow, frame.floor)
  gl.uniform1f(uniforms.uHouse, frame.house)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
}

export function setLayout(next: Layout): void {
  layout = next
}

/**
 * Puts the lights into `host` and keeps them running until what is returned is called. `flat` is told
 * when there is no picture to show, so that the host can show something simpler in its place.
 */
export function mountLights(host: HTMLElement, flat: (flat: boolean) => void): () => void {
  onFlat = flat
  if (!start()) {
    if (!reported) note('lights: no WebGL, showing a still picture')
    reported = true
    flat(true)
    return () => {}
  }
  flat(false)
  host.append(canvas)
  sinceDraw = Infinity
  slowFrames = 0
  const stop = watchShow(draw)
  return () => {
    stop()
    canvas.remove()
    onFlat = undefined
  }
}

/** How many lamps there are, for whoever draws the truss they hang from. */
export const LAMPS = FIXTURES
