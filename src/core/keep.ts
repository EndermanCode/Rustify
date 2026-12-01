// A place to keep answers for showing again: a limited number of them, each with the time it was
// received, so that whoever shows one can tell a fresh answer from one that is due for a new look.

export interface Keeper {
  get<T>(key: string): T | undefined
  /** When the answer was received, as given to `set`; 0 if it was not, or is no longer good enough. */
  receivedAt(key: string): number
  /** Keeps an answer. `at` is when it was received; 0 for one of unknown age, to be shown but looked up again. */
  set(key: string, data: unknown, at: number): void
  /** Changes a kept answer in place; its age stays what it was. Does nothing if there is none. */
  update<T>(key: string, change: (data: T) => T): void
  /** Marks an answer as due for a new look, while keeping it for showing until then. */
  expire(key: string): void
  clear(): void
  /** The latest answers first. */
  recent(): [key: string, data: unknown][]
  /** Calls `listener` whenever the answer for `key` changes, until what is returned is called. */
  subscribe(key: string, listener: () => void): () => void
}

/** @param limit how many answers are kept; the one used longest ago makes room for a new one */
export function createKeeper(limit: number): Keeper {
  const kept = new Map<string, { data: unknown; at: number }>()
  const listeners = new Map<string, Set<() => void>>()
  const tell = (key: string): void => listeners.get(key)?.forEach((listener) => listener())

  return {
    get<T>(key: string) {
      const entry = kept.get(key)
      if (!entry) return undefined
      // Being asked for is being used: the entry moves to the back of the line.
      kept.delete(key)
      kept.set(key, entry)
      return entry.data as T
    },
    receivedAt: (key) => kept.get(key)?.at ?? 0,
    set(key, data, at) {
      kept.delete(key)
      kept.set(key, { data, at })
      if (kept.size > limit) {
        const oldest = kept.keys().next().value!
        kept.delete(oldest)
        tell(oldest)
      }
      tell(key)
    },
    update<T>(key: string, change: (data: T) => T) {
      const entry = kept.get(key)
      if (!entry) return
      const next = change(entry.data as T)
      if (next === entry.data) return
      entry.data = next
      tell(key)
    },
    expire(key) {
      const entry = kept.get(key)
      if (entry) entry.at = 0
    },
    clear() {
      const keys = [...kept.keys()]
      kept.clear()
      keys.forEach(tell)
    },
    recent: () => [...kept].reverse().map(([key, entry]) => [key, entry.data]),
    subscribe(key, listener) {
      let set = listeners.get(key)
      if (!set) listeners.set(key, (set = new Set()))
      set.add(listener)
      return () => {
        set.delete(listener)
        if (set.size === 0) listeners.delete(key)
      }
    }
  }
}
