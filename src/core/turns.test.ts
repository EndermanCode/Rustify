import { describe, expect, it } from 'vitest'
import { createQueue } from './turns'

describe('createQueue', () => {
  it('does one thing after the other, however long each takes', async () => {
    const inTurn = createQueue()
    const done: string[] = []
    const work = (name: string, ms: number) => () =>
      new Promise<string>((resolve) =>
        setTimeout(() => {
          done.push(name)
          resolve(name)
        }, ms)
      )
    expect(await Promise.all([inTurn(work('slow', 20)), inTurn(work('quick', 0)), inTurn(work('last', 5))])).toEqual(['slow', 'quick', 'last'])
    expect(done).toEqual(['slow', 'quick', 'last'])
  })

  it('goes on after something failed, and tells only the one who asked', async () => {
    const inTurn = createQueue()
    const failing = inTurn(() => Promise.reject(new Error('no')))
    const next = inTurn(async () => 'yes')
    await expect(failing).rejects.toThrow('no')
    await expect(next).resolves.toBe('yes')
  })
})
