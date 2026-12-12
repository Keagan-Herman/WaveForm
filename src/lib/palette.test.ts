import { describe, it, expect } from 'vitest'
import {
  extractSwatches,
  glowSwatches,
  hexToOklab,
  oklabToHex,
  rgbToOklab,
  brightnessShift,
  toGlowSwatch,
  toOklch,
} from './palette'

/** RGBA pixels: each [r, g, b, count] adds count opaque pixels of that colour. */
function pixels(...parts: [number, number, number, number][]) {
  const total = parts.reduce((n, p) => n + p[3], 0)
  const out = new Uint8ClampedArray(total * 4)
  let i = 0
  for (const [r, g, b, count] of parts) {
    for (let k = 0; k < count; k++, i += 4) {
      out[i] = r
      out[i + 1] = g
      out[i + 2] = b
      out[i + 3] = 255
    }
  }
  return out
}

const hueDeg = (hex: string) => ((toOklch(hexToOklab(hex)).h * 180) / Math.PI + 360) % 360

describe('OKLab conversion', () => {
  it('round-trips sRGB colours', () => {
    for (const hex of ['#000000', '#ffffff', '#ff0000', '#1e90ff', '#7a3b10']) {
      expect(oklabToHex(hexToOklab(hex))).toBe(hex)
    }
  })

  it('gives white a lightness of 1 and no chroma', () => {
    const white = rgbToOklab(255, 255, 255)
    expect(white.L).toBeGreaterThan(0.999)
    expect(Math.hypot(white.a, white.b)).toBeLessThan(1e-3)
  })

  it('maps an out-of-gamut colour back into sRGB', () => {
    const hex = oklabToHex({ L: 0.7, a: 0.4, b: 0.4 })
    expect(hex).toMatch(/^#[0-9a-f]{6}$/)
  })
})

describe('extractSwatches', () => {
  it('finds both colours of a two-colour cover', () => {
    const swatches = extractSwatches(pixels([220, 30, 30, 500], [30, 60, 220, 500]))
    expect(swatches.length).toBeGreaterThanOrEqual(2)
    const hues = swatches.slice(0, 2).map(hueDeg)
    expect(hues.some(h => h < 40 || h > 340)).toBe(true) // red
    expect(hues.some(h => h > 240 && h < 290)).toBe(true) // blue
  })

  it('ranks a small vivid accent above a large white area', () => {
    const swatches = extractSwatches(pixels([250, 250, 250, 900], [40, 90, 230, 100]))
    const firstHue = hueDeg(swatches[0])
    expect(firstHue).toBeGreaterThan(240)
    expect(firstHue).toBeLessThan(290)
  })

  it('merges near-identical shades into one swatch', () => {
    const swatches = extractSwatches(pixels([200, 40, 40, 500], [205, 42, 38, 500]))
    expect(swatches.length).toBe(1)
  })

  it('returns no swatches for empty or transparent input', () => {
    expect(extractSwatches(new Uint8ClampedArray(0))).toEqual([])
    expect(extractSwatches(new Uint8ClampedArray(16))).toEqual([])
  })

  it('is deterministic', () => {
    const data = pixels([10, 200, 120, 300], [240, 180, 20, 200], [20, 20, 20, 500])
    expect(extractSwatches(data)).toEqual(extractSwatches(data))
  })
})

describe('glow swatches', () => {
  it('lifts a very dark colour so it can be seen', () => {
    expect(toOklch(hexToOklab(toGlowSwatch('#200505'))).L).toBeGreaterThan(0.6)
  })

  it('keeps greys grey', () => {
    expect(toOklch(hexToOklab(toGlowSwatch('#808080'))).C).toBeLessThan(0.03)
  })

  it('always returns at least two entries, main colour first', () => {
    const out = glowSwatches('#3366cc', [], '#cc6633')
    expect(out.length).toBe(2)
    expect(out[0]).toBe(toGlowSwatch('#3366cc'))
  })

  it('skips swatches that look the same as one already chosen', () => {
    const out = glowSwatches('#3366cc', ['#3467cb', '#cc3333'], '#00ff00')
    expect(out.length).toBe(2)
    expect(hueDeg(out[1]) < 40 || hueDeg(out[1]) > 340).toBe(true)
  })
})

describe('brightnessShift', () => {
  it('stays on the accent for dark passages and leans over for bright ones', () => {
    expect(brightnessShift(0.2)).toBe(0)
    expect(brightnessShift(0.55)).toBeGreaterThan(0.2)
    expect(brightnessShift(1)).toBeCloseTo(0.7, 5)
  })
})
