import { describe, expect, it } from 'vitest'
import { activeIndex, parseLrc } from './lrc'

describe('parseLrc', () => {
  it('parses timestamps with two- and three-digit fractions', () => {
    expect(parseLrc('[00:12.50] Hello\n[01:02.345] World')).toEqual([
      { t: 12500, text: 'Hello' },
      { t: 62345, text: 'World' }
    ])
  })

  it('accepts timestamps without a fraction', () => {
    expect(parseLrc('[02:03] Line')).toEqual([{ t: 123000, text: 'Line' }])
  })

  it('drops metadata tags and blank lines', () => {
    expect(parseLrc('[ar: Artist]\n[ti: Title]\n\n[00:01.00] First')).toEqual([{ t: 1000, text: 'First' }])
  })

  it('expands repeated lines and sorts by time', () => {
    expect(parseLrc('[00:30.00][00:10.00] Chorus\n[00:20.00] Verse')).toEqual([
      { t: 10000, text: 'Chorus' },
      { t: 20000, text: 'Verse' },
      { t: 30000, text: 'Chorus' }
    ])
  })

  it('keeps empty timed lines as instrumental gaps', () => {
    expect(parseLrc('[00:05.00]\r\n[00:09.00] After')).toEqual([
      { t: 5000, text: '' },
      { t: 9000, text: 'After' }
    ])
  })

  it('leaves brackets inside the text alone', () => {
    expect(parseLrc('[00:01.00] one [00:02.00] two')).toEqual([{ t: 1000, text: 'one [00:02.00] two' }])
  })
})

describe('activeIndex', () => {
  const lines = parseLrc('[00:10.00] a\n[00:20.00] b\n[00:30.00] c')

  it('is -1 before the first line', () => {
    expect(activeIndex(lines, 9999)).toBe(-1)
    expect(activeIndex([], 5000)).toBe(-1)
  })

  it('switches exactly at a line start', () => {
    expect(activeIndex(lines, 10000)).toBe(0)
    expect(activeIndex(lines, 19999)).toBe(0)
    expect(activeIndex(lines, 20000)).toBe(1)
  })

  it('stays on the last line after it', () => {
    expect(activeIndex(lines, 999999)).toBe(2)
  })
})
