import { describe, expect, it, vi } from 'vitest'
import { createStore } from './store'

describe('createStore', () => {
  it('hands out what was put in', () => {
    const store = createStore({ a: 1, b: 'x' })
    store.set({ a: 2 })
    expect(store.get()).toEqual({ a: 2, b: 'x' })
  })

  it('tells listeners of a change, and not of a value that stayed the same', () => {
    const store = createStore({ a: 1, list: [1] })
    const heard = vi.fn()
    store.subscribe(heard)
    store.set({ a: 1 })
    store.set((now) => ({ list: now.list }))
    expect(heard).not.toHaveBeenCalled()
    store.set({ a: 2 })
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('keeps its object when nothing changed, so that nothing looks new', () => {
    const store = createStore({ a: 1 })
    const before = store.get()
    store.set({ a: 1 })
    expect(store.get()).toBe(before)
  })

  it('stops telling a listener that left', () => {
    const store = createStore({ a: 1 })
    const heard = vi.fn()
    const leave = store.subscribe(heard)
    leave()
    store.set({ a: 2 })
    expect(heard).not.toHaveBeenCalled()
  })

  it('lets a listener leave while the others are being told', () => {
    const store = createStore({ a: 1 })
    const second = vi.fn()
    const leave = store.subscribe(() => leave())
    store.subscribe(second)
    store.set({ a: 2 })
    expect(second).toHaveBeenCalledTimes(1)
  })
})
