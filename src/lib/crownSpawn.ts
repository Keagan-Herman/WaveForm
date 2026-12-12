import type { QualityLevel } from '@/stores/visualiserStore'

/**
 * How many particle-crown sparks to start this frame. The numbers are the original CPU crown's
 * (tuned for a pool of 1,500), scaled to the GPU pool so the crown looks as full at 4 thousand
 * or 65 thousand particles. Pure so it can be tested; the GPU does the rest.
 */

/** Pool the original numbers were tuned for */
export const ORIGINAL_POOL = 1500

export interface CrownSpawnInput {
  pool: number
  quality: QualityLevel
  /** True only on the frame a beat begins */
  beatStarted: boolean
  beatConfidence: number
  bassPower: number
  random: () => number
}

export interface CrownSpawnPlan {
  /** Sparks thrown off the orb's surface; they take the first slots of this frame's range */
  burst: number
  /** Burst plus the pole trickle */
  total: number
  /** Outward speed of burst sparks, world units per second */
  burstSpeed: number
  /**
   * Light per spark. More sparks overlap more, so each is dimmer; the square root keeps the
   * bigger pools a little brighter overall, which is the point of having them.
   */
  lightPerParticle: number
}

export function crownSpawn(input: CrownSpawnInput): CrownSpawnPlan {
  const { pool, quality, beatStarted, beatConfidence, bassPower, random } = input
  const scale = Math.max(1, pool / ORIGINAL_POOL)
  const confidence = Math.min(1, Math.max(0, beatConfidence))

  let burst = 0
  if (beatStarted) {
    const base = quality === 'Low' ? 15 + confidence * 15 : 40 + confidence * 40
    burst = Math.floor(base * scale)
  }
  // The trickle is skipped on Low, as before
  const trickle = quality === 'Low' ? 0 : Math.floor((2 + Math.floor(random() * 3)) * scale)

  // Never ask for more slots than the ring has: a full lap would reset sparks born this frame
  burst = Math.min(burst, pool)
  const total = Math.min(pool, burst + trickle)

  return {
    burst,
    total,
    burstSpeed: 0.8 + bassPower * 1.2,
    lightPerParticle: 1 / Math.sqrt(scale),
  }
}
