import { describe, expect, it } from 'vitest'
import { isAt, moved, placeAt, rearranged } from './queue'

const entry = (n: number, provider = 'context') => ({ uri: `spotify:track:${n}`, uid: `u${n}`, provider, metadata: { title: `T${n}` } })
const uids = (list: { uid: string }[] | null): string[] | undefined => list?.map((raw) => raw.uid)

describe('rearranged', () => {
  const next = [entry(1, 'queue'), entry(2, 'queue'), entry(3), entry(4), entry(5)]

  it('moves an entry in front of another one', () => {
    expect(uids(rearranged(next, entry(5), { before: entry(3) }))).toEqual(['u1', 'u2', 'u5', 'u3', 'u4'])
    expect(uids(rearranged(next, entry(1), { before: entry(4) }))).toEqual(['u2', 'u3', 'u1', 'u4', 'u5'])
  })

  it('moves an entry behind another one', () => {
    expect(uids(rearranged(next, entry(3), { after: entry(5) }))).toEqual(['u1', 'u2', 'u4', 'u5', 'u3'])
  })

  it('makes an entry put among what the user queued one of those', () => {
    const result = rearranged(next, entry(4), { before: entry(2) })!
    expect(uids(result)).toEqual(['u1', 'u4', 'u2', 'u3', 'u5'])
    expect(result[1].provider).toBe('queue')
    expect(result[1].metadata).toEqual({ title: 'T4', is_queued: 'true' })
    // Behind them, it stays what it was.
    expect(rearranged(next, entry(4), { before: entry(3) })![2].provider).toBe('context')
  })

  it('leaves the other entries as they were', () => {
    const result = rearranged(next, entry(5), { before: entry(1) })!
    expect(result[1]).toBe(next[0])
    expect(result[4]).toBe(next[3])
  })

  it('gives nothing for an entry that is gone', () => {
    expect(rearranged(next, entry(9), { before: entry(1) })).toBeNull()
    expect(rearranged(next, entry(1), { before: entry(9) })).toBeNull()
  })

  it('tells entries of the same track apart by their uid', () => {
    const twice = [entry(1), { ...entry(1), uid: 'again' }, entry(2)]
    expect(uids(rearranged(twice, { uri: 'spotify:track:1', uid: 'again' }, { before: entry(1) }))).toEqual(['again', 'u1', 'u2'])
  })
})

describe('isAt', () => {
  const next = [entry(1), entry(2), entry(3)]
  it('says whether an entry is where it was meant to go', () => {
    expect(isAt(next, entry(2), { before: entry(3) })).toBe(true)
    expect(isAt(next, entry(2), { after: entry(1) })).toBe(true)
    expect(isAt(next, entry(1), { after: entry(3) })).toBe(false)
    expect(isAt(next, entry(9), { before: entry(1) })).toBe(false)
  })
})

describe('placeAt', () => {
  const list = [entry(1), entry(2)]
  it('names the entry to go in front of, or the last one at the end', () => {
    expect(placeAt(list, 0)).toEqual({ before: list[0] })
    expect(placeAt(list, 1)).toEqual({ before: list[1] })
    expect(placeAt(list, 2)).toEqual({ after: list[1] })
    expect(placeAt([], 0)).toBeNull()
  })
})

describe('moved', () => {
  it('moves an item to its new index', () => {
    expect(moved(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd'])
    expect(moved(['a', 'b', 'c', 'd'], 3, 0)).toEqual(['d', 'a', 'b', 'c'])
    expect(moved(['a', 'b', 'c', 'd'], 1, 1)).toEqual(['a', 'b', 'c', 'd'])
  })
})
