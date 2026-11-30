import { describe, expect, it } from 'vitest'
import { createKeeper } from './keep'

describe('createKeeper', () => {
  it('keeps answers with the time they were received', () => {
    const keeper = createKeeper(10)
    keeper.set('a', { n: 1 }, 500)
    expect(keeper.get('a')).toEqual({ n: 1 })
    expect(keeper.receivedAt('a')).toBe(500)
    expect(keeper.get('b')).toBeUndefined()
    expect(keeper.receivedAt('b')).toBe(0)
  })

  it('makes room by dropping the answer used longest ago', () => {
    const keeper = createKeeper(2)
    keeper.set('a', 1, 1)
    keeper.set('b', 2, 2)
    keeper.get('a')
    keeper.set('c', 3, 3)
    expect(keeper.get('b')).toBeUndefined()
    expect(keeper.get('a')).toBe(1)
    expect(keeper.recent().map(([key]) => key)).toEqual(['a', 'c'])
  })

  it('changes an answer in place without making it any fresher', () => {
    const keeper = createKeeper(10)
    keeper.set('a', [1], 500)
    keeper.update<number[]>('a', (old) => [...old, 2])
    keeper.update<number[]>('missing', () => [9])
    expect(keeper.get('a')).toEqual([1, 2])
    expect(keeper.receivedAt('a')).toBe(500)
    expect(keeper.get('missing')).toBeUndefined()
  })

  it('keeps showing an expired answer but no longer vouches for it', () => {
    const keeper = createKeeper(10)
    keeper.set('a', 1, 500)
    keeper.expire('a')
    expect(keeper.get('a')).toBe(1)
    expect(keeper.receivedAt('a')).toBe(0)
  })

  it('tells whoever watches an answer when it changes, and only then', () => {
    const keeper = createKeeper(1)
    const seen: string[] = []
    const stop = keeper.subscribe('a', () => seen.push('a'))
    keeper.subscribe('b', () => seen.push('b'))
    keeper.set('a', 1, 1)
    keeper.update<number>('a', (n) => n + 1)
    keeper.update<number>('a', (n) => n)
    // Setting b pushes a out, which is a change to a as well.
    keeper.set('b', 1, 1)
    expect(seen).toEqual(['a', 'a', 'a', 'b'])
    stop()
    keeper.set('a', 5, 5)
    expect(seen.filter((key) => key === 'a').length).toBe(3)
  })

  it('forgets everything when cleared', () => {
    const keeper = createKeeper(10)
    let told = 0
    keeper.subscribe('a', () => told++)
    keeper.set('a', 1, 1)
    keeper.clear()
    expect(keeper.get('a')).toBeUndefined()
    expect(told).toBe(2)
  })
})
