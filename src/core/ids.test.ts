import { describe, expect, it } from 'vitest'
import { hexToId, idToHex } from './ids'

describe('spotify ids', () => {
  it('converts between the base-62 id and the hex gid, both ways', () => {
    // 62^21 is "1" followed by 21 zeros in base 62.
    const hex = (62n ** 21n).toString(16).padStart(32, '0')
    expect(idToHex('1000000000000000000000')).toBe(hex)
    expect(hexToId(hex)).toBe('1000000000000000000000')
    for (const id of ['4uLU6hMCjMI75M1A2tKUQC', '0000000000000000000001', '7GhIk7Il098yCjg4BQjzvb']) {
      const gid = idToHex(id)
      expect(gid).toMatch(/^[0-9a-f]{32}$/)
      expect(hexToId(gid!)).toBe(id)
    }
  })

  it('rejects what is not an id', () => {
    expect(idToHex('short')).toBeNull()
    expect(idToHex('4uLU6hMCjMI75M1A2tKU-C')).toBeNull()
    expect(idToHex('ZZZZZZZZZZZZZZZZZZZZZZ')).toBeNull()
    expect(hexToId('xyz')).toBeNull()
  })
})
