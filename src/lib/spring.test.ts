import { describe, it, expect } from 'vitest'
import { createSpring, stepSpring, criticalDamping, decayFactor } from './spring'

function run(fps: number, seconds: number, kick: number) {
  const s = createSpring(0)
  s.velocity = kick
  const k = 120
  const c = 14
  const frames = Math.round(fps * seconds)
  for (let i = 0; i < frames; i++) stepSpring(s, 0, k, c, 1 / fps)
  return s
}

describe('stepSpring', () => {
  it('settles back to the target after a kick', () => {
    const s = run(60, 3, -20)
    expect(Math.abs(s.value)).toBeLessThan(1e-3)
    expect(Math.abs(s.velocity)).toBeLessThan(1e-2)
  })

  it('gives the same motion at 30, 60 and 144 frames a second', () => {
    const at30 = run(30, 0.2, -20).value
    const at60 = run(60, 0.2, -20).value
    const at144 = run(144, 0.2, -20).value
    expect(Math.abs(at30 - at60)).toBeLessThan(0.02)
    expect(Math.abs(at144 - at60)).toBeLessThan(0.02)
  })

  it('moves toward a new target', () => {
    const s = createSpring(0)
    const k = 50
    for (let i = 0; i < 300; i++) stepSpring(s, 5, k, criticalDamping(k), 1 / 60)
    expect(s.value).toBeCloseTo(5, 2)
  })

  it('does not overshoot when critically damped', () => {
    const s = createSpring(0)
    const k = 80
    let max = 0
    for (let i = 0; i < 240; i++)
      max = Math.max(max, stepSpring(s, 1, k, criticalDamping(k), 1 / 60))
    expect(max).toBeLessThan(1.0001)
  })

  it('caps a long frame instead of exploding', () => {
    const s = createSpring(0)
    s.velocity = -20
    stepSpring(s, 0, 120, 14, 5)
    expect(Number.isFinite(s.value)).toBe(true)
    expect(Math.abs(s.value)).toBeLessThan(2)
  })

  it('ignores a negative frame time', () => {
    const s = createSpring(1)
    stepSpring(s, 0, 120, 14, -1)
    expect(s.value).toBe(1)
  })
})

describe('decayFactor', () => {
  it('compounds the same over one second at any frame rate', () => {
    const tau = 0.25
    let a = 1
    let b = 1
    for (let i = 0; i < 30; i++) a *= decayFactor(1 / 30, tau)
    for (let i = 0; i < 144; i++) b *= decayFactor(1 / 144, tau)
    expect(a).toBeCloseTo(Math.exp(-4), 6)
    expect(b).toBeCloseTo(Math.exp(-4), 6)
  })

  it('returns 0 for a zero time constant', () => {
    expect(decayFactor(1 / 60, 0)).toBe(0)
  })
})
