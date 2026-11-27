// Things that leave the screen get time to do so: they stay mounted while their exit transition runs,
// along the same path they came in on.

import { useEffect, useRef, useState } from 'react'

/**
 * Keeps showing `value` for `exitMs` after it became null. While `closing`, the surface plays its exit;
 * a new value arriving in that time simply takes over, and the transition turns around from where it is.
 */
export function usePresence<T>(value: T | null, exitMs: number): { value: T | null; closing: boolean } {
  const [kept, setKept] = useState(value)
  useEffect(() => {
    if (value !== null) {
      setKept(value)
      return
    }
    const t = setTimeout(() => setKept(null), exitMs)
    return () => clearTimeout(t)
  }, [value, exitMs])
  const shown = value ?? kept
  return { value: shown, closing: value === null && shown !== null }
}

export interface Layer<T> {
  key: number
  item: T
}

/**
 * For cross-fading pictures: the previous item stays underneath for `holdMs`, until the new one has
 * faded in over it. `id` says when the item counts as a different one.
 */
export function useCrossfade<T>(item: T | null, id: string | null, holdMs: number): Layer<T>[] {
  const [layers, setLayers] = useState<Layer<T>[]>([])
  const counter = useRef(0)
  const latest = useRef(item)
  latest.current = item

  useEffect(() => {
    const next = latest.current
    if (id === null || next === null) {
      setLayers([])
      return
    }
    setLayers((old) => [...old.slice(-1), { item: next, key: ++counter.current }])
    const t = setTimeout(() => setLayers((old) => old.slice(-1)), holdMs)
    return () => clearTimeout(t)
  }, [id, holdMs])

  return layers
}
