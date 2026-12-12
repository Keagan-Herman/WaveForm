import { describe, it, expect } from 'vitest'
import { ambientSplat, BEAT_SPLAT, gridSize, planBeatSplats } from './fluidPlan'

function seeded(seed: number) {
  let s = seed
  return () => {
    s = (s * 16807) % 2147483647
    return (s - 1) / 2147483646
  }
}

describe('gridSize', () => {
  it('puts the resolution on the short side', () => {
    expect(gridSize(128, 16 / 9)).toEqual([228, 128])
    expect(gridSize(128, 9 / 16)).toEqual([128, 228])
    expect(gridSize(64, 1)).toEqual([64, 64])
  })

  it('survives a zero or broken aspect', () => {
    expect(gridSize(64, 0)).toEqual([64, 64])
    expect(gridSize(64, Number.NaN)).toEqual([64, 64])
  })
})

describe('planBeatSplats', () => {
  it('makes the asked number of splats inside the margins', () => {
    const splats = planBeatSplats(50, 0.5, 0.5, seeded(7))
    expect(splats.length).toBe(50)
    for (const s of splats) {
      expect(s.x).toBeGreaterThanOrEqual(BEAT_SPLAT.MARGIN)
      expect(s.x).toBeLessThanOrEqual(1 - BEAT_SPLAT.MARGIN)
      expect(s.y).toBeGreaterThanOrEqual(BEAT_SPLAT.MARGIN)
      expect(s.y).toBeLessThanOrEqual(1 - BEAT_SPLAT.MARGIN)
    }
  })

  it('pushes harder and wider with more bass and a surer beat', () => {
    const soft = planBeatSplats(1, 0, 0, seeded(3))[0]
    const hard = planBeatSplats(1, 1, 1, seeded(3))[0]
    expect(Math.hypot(hard.dx, hard.dy)).toBeGreaterThan(Math.hypot(soft.dx, soft.dy) * 3)
    expect(hard.radius).toBeGreaterThan(soft.radius)
    expect(hard.brightness).toBeGreaterThan(soft.brightness)
  })

  it('clamps out-of-range inputs and treats a bad count as none', () => {
    const wild = planBeatSplats(1, 9, 9, seeded(5))[0]
    const max = planBeatSplats(1, 1, 1, seeded(5))[0]
    expect(wild.dx).toBeCloseTo(max.dx)
    expect(planBeatSplats(-2, 1, 1, seeded(5)).length).toBe(0)
  })
})

describe('ambientSplat', () => {
  it('pushes along the circle it moves on', () => {
    const s = ambientSplat(0, 0.5)
    expect(s.x).toBeCloseTo(0.78)
    expect(s.y).toBeCloseTo(0.5)
    expect(s.dx).toBeCloseTo(0)
    expect(s.dy).toBeGreaterThan(0)
  })
})
