// A place for values that change, which tells those who asked whenever one of them does.

export interface Store<T> {
  get(): T
  /**
   * Takes new values for some of the fields, or a function that works them out from what is there.
   * Listeners hear of it only if a field is not what it was before.
   */
  set(change: Partial<T> | ((now: T) => Partial<T>)): void
  /** Calls `listener` after every change, until what is returned is called. */
  subscribe(listener: () => void): () => void
}

export function createStore<T extends object>(initial: T): Store<T> {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set(change) {
      const patch = typeof change === 'function' ? change(value) : change
      let changed = false
      for (const key in patch) {
        if (!Object.is(patch[key], value[key])) changed = true
      }
      if (!changed) return
      value = { ...value, ...patch }
      // A listener that leaves while the others are told must not upset the round.
      for (const listener of [...listeners]) listener()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}
