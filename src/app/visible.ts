// Work that only matters while the window is being drawn.

/**
 * Calls `work` about every `ms` milliseconds for as long as the window is drawn, until what is
 * returned is called. Each call rides on an animation frame: a window that is hidden, minimised or
 * waiting in the tray draws none, so nothing is done there. A timer alone would run on regardless,
 * because the app asks the browser not to slow timers down in the background.
 */
export function everyVisible(ms: number, work: () => void): () => void {
  let frame = 0
  const timer = setInterval(() => {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      work()
    })
  }, ms)
  return () => {
    clearInterval(timer)
    cancelAnimationFrame(frame)
  }
}
