import { describe, it, expect } from 'vitest'
import { SpectrumHistory, lineScroll } from './spectrumHistory'

const row = (value: number, bars = 4) => new Uint8Array(bars).fill(value)

describe('SpectrumHistory', () => {
  it('writes nothing on the first call, which only sets the clock', () => {
    const h = new SpectrumHistory(4, 8, 10)
    expect(h.advance(5, row(200))).toBe(false)
    expect(h.pushes).toBe(0)
  })

  it('writes rows at a fixed rate whatever the frame rate', () => {
    const fast = new SpectrumHistory(4, 64, 30)
    const slow = new SpectrumHistory(4, 64, 30)
    fast.advance(0, row(1))
    slow.advance(0, row(1))
    for (let f = 1; f <= 144; f++) fast.advance(f / 144, row(1))
    for (let f = 1; f <= 30; f++) slow.advance(f / 30, row(1))
    expect(fast.pushes).toBe(30)
    expect(slow.pushes).toBe(30)
  })

  it('does nothing when called twice in the same frame', () => {
    const h = new SpectrumHistory(4, 8, 10)
    h.advance(0, row(0))
    expect(h.advance(0.15, row(9))).toBe(true)
    expect(h.advance(0.15, row(9))).toBe(false)
    expect(h.pushes).toBe(1)
  })

  it('keeps the fraction toward the next row', () => {
    const h = new SpectrumHistory(4, 8, 10)
    h.advance(0, row(0))
    h.advance(0.25, row(0))
    expect(h.pushes).toBe(2)
    expect(h.phase).toBeCloseTo(0.5)
  })

  it('reads rows by age, newest first', () => {
    const h = new SpectrumHistory(4, 8, 10)
    h.advance(0, row(0))
    h.advance(0.1, row(10))
    h.advance(0.2, row(20))
    h.advance(0.3, row(30))
    expect(h.valueAt(0, 0)).toBe(30)
    expect(h.valueAt(3, 1)).toBe(20)
    expect(h.valueAt(2, 2)).toBe(10)
  })

  it('wraps around and keeps the newest rows', () => {
    const h = new SpectrumHistory(2, 4, 10)
    h.advance(0, row(0, 2))
    for (let i = 1; i <= 10; i++) h.advance(i / 10, row(i, 2))
    expect(h.valueAt(0, 0)).toBe(10)
    expect(h.valueAt(0, 3)).toBe(7)
    // Ages past the end clamp to the oldest row
    expect(h.valueAt(0, 99)).toBe(7)
  })

  it('caps a long frame so the record does not jump', () => {
    const h = new SpectrumHistory(4, 64, 30)
    h.advance(0, row(0))
    h.advance(0.5, row(5))
    expect(h.pushes).toBe(7)
  })

  it('clears stale rows after the visualiser was away', () => {
    const h = new SpectrumHistory(2, 8, 10)
    h.advance(0, row(0, 2))
    h.advance(0.1, row(50, 2))
    h.advance(10, row(60, 2))
    expect(h.valueAt(0, 0)).toBe(60)
    expect(h.valueAt(0, 2)).toBe(0)
  })

  it('pads a short spectrum with zeros', () => {
    const h = new SpectrumHistory(4, 4, 10)
    h.advance(0, row(0))
    h.advance(0.1, new Uint8Array([9, 9]))
    expect(h.valueAt(1, 0)).toBe(9)
    expect(h.valueAt(3, 0)).toBe(0)
  })
})

describe('lineScroll', () => {
  it('scrolls one line every rowsPerLine rows', () => {
    expect(lineScroll(0, 0, 2)).toEqual({ ageOffset: 0, scroll: 0 })
    expect(lineScroll(1, 0, 2)).toEqual({ ageOffset: 1, scroll: 0.5 })
    expect(lineScroll(1, 0.5, 2).scroll).toBeCloseTo(0.75)
    expect(lineScroll(2, 0, 2)).toEqual({ ageOffset: 0, scroll: 0 })
  })

  it('keeps each line on the same moment of music between rows', () => {
    // Line 3 with 2 rows per line: age 6 after an even push count, age 7 after the next push.
    // One push later every row is one row older, so age 7 is the same row as age 6 was.
    const before = lineScroll(10, 0.9, 2)
    const after = lineScroll(11, 0.0, 2)
    expect(3 * 2 + after.ageOffset).toBe(3 * 2 + before.ageOffset + 1)
    expect(after.scroll).toBeGreaterThan(before.scroll - 0.1)
  })

  it('treats rowsPerLine below 1 as 1', () => {
    expect(lineScroll(5, 0.25, 0)).toEqual({ ageOffset: 0, scroll: 0.25 })
  })
})
