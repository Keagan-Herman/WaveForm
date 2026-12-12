/**
 * A damped spring for camera motion, stepped with a fixed sub-step so it behaves the same at
 * 30, 60 or 144 frames a second.
 *
 * value' = velocity, velocity' = -stiffness * (value - target) - damping * velocity
 */
export interface Spring {
  value: number
  velocity: number
}

/** Longest single integration step, in seconds. */
const MAX_STEP_S = 1 / 240
/** Frames longer than this (a background tab, a debugger pause) are treated as this long. */
const MAX_FRAME_S = 0.1

export function createSpring(value = 0): Spring {
  return { value, velocity: 0 }
}

/** Advance the spring toward target by dt seconds, in place. Returns the new value. */
export function stepSpring(
  spring: Spring,
  target: number,
  stiffness: number,
  damping: number,
  dt: number
): number {
  let remaining = Math.min(Math.max(dt, 0), MAX_FRAME_S)
  while (remaining > 0) {
    const h = Math.min(remaining, MAX_STEP_S)
    // Semi-implicit Euler: update velocity first, then position with the new velocity
    const accel = -stiffness * (spring.value - target) - damping * spring.velocity
    spring.velocity += accel * h
    spring.value += spring.velocity * h
    remaining -= h
  }
  return spring.value
}

/** Damping that just avoids overshoot for a given stiffness. */
export function criticalDamping(stiffness: number): number {
  return 2 * Math.sqrt(stiffness)
}

/**
 * Exponential decay factor for a value with time constant tau seconds over dt seconds.
 * Multiplying by this every frame gives the same fade at any frame rate.
 */
export function decayFactor(dt: number, tau: number): number {
  if (tau <= 0) return 0
  return Math.exp(-Math.max(dt, 0) / tau)
}
