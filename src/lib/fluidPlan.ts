/**
 * fluidPlan.ts
 *
 * The parts of the Fluid mode that don't need a GPU: grid sizes, and where the beat splats
 * land and how hard they push. Kept apart from the solver so they can be tested.
 */

/** Grid size with `resolution` cells on the short side and the screen's aspect ratio. */
export function gridSize(resolution: number, aspect: number): [number, number] {
  const safeAspect = aspect > 0 && Number.isFinite(aspect) ? aspect : 1
  const wide = safeAspect >= 1 ? safeAspect : 1 / safeAspect
  const short = Math.max(1, Math.round(resolution))
  const long = Math.max(1, Math.round(resolution * wide))
  return safeAspect >= 1 ? [long, short] : [short, long]
}

export interface Splat {
  /** 0–1 screen position, y up */
  x: number
  y: number
  /** Push in grid cells per second */
  dx: number
  dy: number
  /** Gaussian radius in screen heights squared */
  radius: number
  /** Dye brightness multiplier for the splat's colour */
  brightness: number
  /** Which cover colour to use, as an index to wrap into the swatch list */
  swatch: number
}

export const BEAT_SPLAT = {
  /** Push at full confidence and no bass, in grid cells per second */
  FORCE: 900,
  RADIUS: 0.006,
  BRIGHTNESS: 1.1,
  /** Keep splats away from the edges, where walls would flatten them */
  MARGIN: 0.15,
}

/**
 * Splats for one beat. Bigger, harder and brighter with more bass and a surer beat.
 * `random` returns 0–1 (Math.random in the app, a seeded one in tests).
 */
export function planBeatSplats(
  count: number,
  bass: number,
  confidence: number,
  random: () => number
): Splat[] {
  const b = Math.min(1, Math.max(0, bass))
  const c = Math.min(1, Math.max(0, confidence))
  const span = 1 - 2 * BEAT_SPLAT.MARGIN
  const force = BEAT_SPLAT.FORCE * (0.5 + 0.5 * c) * (0.7 + b)
  const splats: Splat[] = []
  for (let i = 0; i < Math.max(0, Math.floor(count)); i++) {
    const angle = random() * Math.PI * 2
    splats.push({
      x: BEAT_SPLAT.MARGIN + random() * span,
      y: BEAT_SPLAT.MARGIN + random() * span,
      dx: Math.cos(angle) * force,
      dy: Math.sin(angle) * force,
      radius: BEAT_SPLAT.RADIUS * (0.7 + b),
      brightness: BEAT_SPLAT.BRIGHTNESS * (0.5 + c),
      swatch: Math.floor(random() * 1000),
    })
  }
  return splats
}

/**
 * The slow emitter that keeps the fluid moving between beats: a point circling the centre,
 * pushing along its path. Returns the push for this frame at `angle` (radians).
 */
export function ambientSplat(angle: number, mid: number): Splat {
  const m = Math.min(1, Math.max(0, mid))
  const radius = 0.28
  const force = 180 * (0.25 + m)
  return {
    x: 0.5 + Math.cos(angle) * radius,
    y: 0.5 + Math.sin(angle) * radius,
    dx: -Math.sin(angle) * force,
    dy: Math.cos(angle) * force,
    radius: 0.0025,
    brightness: 0.012 * (0.3 + m),
    swatch: 0,
  }
}
