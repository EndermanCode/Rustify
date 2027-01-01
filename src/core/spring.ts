// Spring physics for gesture-driven motion, described the way a designer thinks about it:
// how much it overshoots and how quickly it gets there.

export interface Spring {
  /** 1 settles without overshoot; below 1 it bounces, the lower the more. */
  damping: number
  /** Roughly the time in seconds to reach the target. Not a duration: a spring has none. */
  response: number
}

export const SPRINGS = {
  /** Default for anything that moves on its own. */
  smooth: { damping: 1, response: 0.42 },
  /** After a flick: the gesture carried momentum, so a little bounce reads as physical. */
  flick: { damping: 0.82, response: 0.36 }
} satisfies Record<string, Spring>

export interface Motion {
  x: number
  /** Units per second. */
  v: number
}

const MAX_STEP = 0.004

/** Advances `motion` towards `target` by `dt` seconds. */
export function stepSpring(motion: Motion, target: number, { damping, response }: Spring, dt: number): void {
  const omega = (2 * Math.PI) / response
  const stiffness = omega * omega
  const friction = 2 * damping * omega
  // Small fixed steps keep the integration stable when a frame takes long.
  for (let left = Math.min(dt, 0.1); left > 0; left -= MAX_STEP) {
    const h = Math.min(left, MAX_STEP)
    motion.v += (-stiffness * (motion.x - target) - friction * motion.v) * h
    motion.x += motion.v * h
  }
}

/** @param precision how near is near enough, in the units of the motion: half a pixel, but far less where the whole way is from 0 to 1 */
export const isSettled = (motion: Motion, target: number, precision = 0.5): boolean =>
  Math.abs(motion.x - target) < precision && Math.abs(motion.v) < precision * 20

/**
 * How far something released at `velocity` (units per second) would still travel if it decelerated
 * like a scroll view. Used to decide where a flick is heading, instead of judging by the release point.
 */
export function project(velocity: number, decelerationRate = 0.998): number {
  return ((velocity / 1000) * decelerationRate) / (1 - decelerationRate)
}

/** Resistance past a boundary: the further the pull, the less the element follows. */
export function rubberband(overshoot: number, dimension: number, constant = 0.55): number {
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot))
}

/** Velocity in units per second from recent `[position, timeMs]` samples; old samples are ignored. */
export function velocityOf(samples: readonly (readonly [number, number])[], now: number, windowMs = 90): number {
  const recent = samples.filter(([, t]) => now - t <= windowMs)
  if (recent.length < 2) return 0
  const [x0, t0] = recent[0]
  const [x1, t1] = recent[recent.length - 1]
  return t1 > t0 ? ((x1 - x0) / (t1 - t0)) * 1000 : 0
}
