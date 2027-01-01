// Drives a number with a spring, frame by frame. Unlike a CSS transition it can be grabbed mid-flight:
// a new target continues from the current position and velocity.

import { isSettled, stepSpring, type Motion, type Spring } from '../core/spring'

/** Whether the person asked their system for less motion. */
export const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)')

export class SpringValue implements Motion {
  x: number
  v = 0
  private target: number
  private spring: Spring = { damping: 1, response: 0.4 }
  private frame = 0
  private last = 0
  private onRest: (() => void) | undefined

  constructor(
    initial: number,
    private readonly onChange: (x: number) => void,
    /** How near to its target the value has to be to count as there, in its own units; for pixels, half of one. */
    private readonly precision = 0.5
  ) {
    this.x = this.target = initial
  }

  get animating(): boolean {
    return this.frame !== 0
  }

  /** Follows a pointer: the value is set directly, without animation. */
  set(x: number): void {
    this.stop()
    this.x = this.target = x
    this.v = 0
    this.onChange(x)
  }

  /**
   * Animates to `target`. Passing `velocity` hands over the speed of the gesture that just ended;
   * leaving it out keeps the velocity of the animation already running.
   */
  to(target: number, spring: Spring, options: { velocity?: number; onRest?(): void } = {}): void {
    this.target = target
    this.spring = spring
    this.onRest = options.onRest
    if (options.velocity !== undefined) this.v = options.velocity
    if (REDUCED_MOTION.matches) {
      // No travelling motion; the surface cross-fades in CSS instead.
      this.stop()
      this.x = target
      this.v = 0
      this.onChange(target)
      this.finish()
      return
    }
    if (this.frame === 0) {
      this.last = performance.now()
      this.frame = requestAnimationFrame(this.tick)
    }
  }

  stop(): void {
    cancelAnimationFrame(this.frame)
    this.frame = 0
  }

  private finish(): void {
    const done = this.onRest
    this.onRest = undefined
    done?.()
  }

  private readonly tick = (now: number): void => {
    stepSpring(this, this.target, this.spring, (now - this.last) / 1000)
    this.last = now
    if (isSettled(this, this.target, this.precision)) {
      this.x = this.target
      this.v = 0
      this.frame = 0
      this.onChange(this.x)
      this.finish()
      return
    }
    this.onChange(this.x)
    this.frame = requestAnimationFrame(this.tick)
  }
}
