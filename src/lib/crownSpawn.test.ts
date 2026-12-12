import { describe, it, expect } from 'vitest'
import { ORIGINAL_POOL, crownSpawn, type CrownSpawnInput } from './crownSpawn'

const base: CrownSpawnInput = {
  pool: ORIGINAL_POOL,
  quality: 'Medium',
  beatStarted: false,
  beatConfidence: 0,
  bassPower: 0,
  random: () => 0,
}

describe('crownSpawn', () => {
  it('matches the original crown at its own pool size', () => {
    expect(crownSpawn({ ...base, beatStarted: true, beatConfidence: 1 }).burst).toBe(80)
    expect(crownSpawn({ ...base, beatStarted: true, beatConfidence: 0 }).burst).toBe(40)
    expect(crownSpawn({ ...base, random: () => 0 }).total).toBe(2)
    expect(crownSpawn({ ...base, random: () => 0.99 }).total).toBe(4)
    expect(crownSpawn(base).lightPerParticle).toBe(1)
  })

  it('throws nothing between beats except the trickle', () => {
    const plan = crownSpawn(base)
    expect(plan.burst).toBe(0)
    expect(plan.total).toBe(2)
  })

  it('scales with the pool', () => {
    const big = crownSpawn({ ...base, pool: 15000, beatStarted: true, beatConfidence: 1 })
    expect(big.burst).toBe(800)
    expect(big.total).toBe(820)
    expect(big.lightPerParticle).toBeCloseTo(1 / Math.sqrt(10))
  })

  it('keeps Low quality to the smaller burst and no trickle', () => {
    const low = crownSpawn({ ...base, quality: 'Low', beatStarted: true, beatConfidence: 1 })
    expect(low.burst).toBe(30)
    expect(low.total).toBe(30)
  })

  it('never asks for more slots than the pool has', () => {
    const tiny = crownSpawn({ ...base, pool: 50, beatStarted: true, beatConfidence: 1 })
    expect(tiny.total).toBeLessThanOrEqual(50)
    expect(tiny.burst).toBeLessThanOrEqual(tiny.total)
  })

  it('speeds bursts up with bass and clamps a stray confidence', () => {
    expect(crownSpawn({ ...base, bassPower: 1 }).burstSpeed).toBeCloseTo(2)
    expect(crownSpawn({ ...base, beatStarted: true, beatConfidence: 3 }).burst).toBe(80)
  })
})
