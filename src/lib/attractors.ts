/**
 * Strange attractors for the Attractor mode. Each one is a 3D flow field: a particle that
 * follows it settles onto a shape it never leaves and never repeats on.
 *
 * The particles are integrated on the GPU. The fields here are the CPU twins of the GLSL in
 * ATTRACTOR_GLSL, used to trace a seed path (so new particles start on the shape) and by the
 * tests, which check every field stays bounded across the whole range the music can push it.
 * Keep the two in step: same formulas, same parameter slots.
 */

export type Vec3 = [number, number, number]
/** Up to four parameters, the same slots as the shader's vec4 uParams */
export type Params = [number, number, number, number]

export interface AttractorDef {
  name: 'Lorenz' | 'Aizawa' | 'Thomas' | 'Halvorsen'
  /** Index the shader switches on (uKind) */
  kind: number
  /** dp/dt at p */
  field: (p: Vec3, k: Params) => Vec3
  /** Parameters at the quiet end (centroid 0) and the bright end (centroid 1) */
  quiet: Params
  bright: Params
  /** Roughly the middle of the shape for these parameters, in attractor units */
  center: (k: Params) => Vec3
  /** World units per attractor unit, so every shape is about the same size on screen */
  scale: number
  /** Attractor time units per second at normal speed */
  timeScale: number
  /** A particle further than this from center has escaped and is respawned */
  bounds: number
  /** Typical |dp/dt| on the shape, for colouring fast and slow parts */
  speedRef: number
  /** The shape's long axis is z, so turn it upright */
  zUp: boolean
  /** A point near the shape to start tracing from */
  start: Vec3
}

export const LORENZ: AttractorDef = {
  name: 'Lorenz',
  kind: 0,
  // k = (sigma, rho, beta, -)
  field: ([x, y, z], [s, r, b]) => [s * (y - x), x * (r - z) - y, x * y - b * z],
  // rho stays above ~24.7, below which the two wings collapse to fixed points. Higher rho
  // makes the wings taller, so the middle moves up with it.
  quiet: [10, 26, 8 / 3, 0],
  bright: [10, 32, 8 / 3, 0],
  center: ([, r]) => [0, 0, r - 3.5],
  scale: 0.14,
  timeScale: 0.45,
  bounds: 90,
  speedRef: 80,
  zUp: true,
  start: [1, 1, 20],
}

export const AIZAWA: AttractorDef = {
  name: 'Aizawa',
  kind: 1,
  // k = (a, b, d, f), with c = 0.6 and e = 0.25 fixed
  field: ([x, y, z], [a, b, d, f]) => [
    (z - b) * x - d * y,
    d * x + (z - b) * y,
    0.6 + a * z - (z * z * z) / 3 - (x * x + y * y) * (1 + 0.25 * z) + f * z * x * x * x,
  ],
  // Higher a opens the sphere and lengthens the tube through its middle
  quiet: [0.8, 0.7, 3.5, 0.1],
  bright: [0.95, 0.7, 3.5, 0.1],
  center: () => [0, 0, 0.7],
  scale: 2.4,
  timeScale: 0.9,
  bounds: 8,
  speedRef: 2,
  zUp: true,
  start: [0.1, 0, 0],
}

export const THOMAS: AttractorDef = {
  name: 'Thomas',
  kind: 2,
  // k = (b, -, -, -); chaotic below about 0.208
  field: ([x, y, z], [b]) => [Math.sin(y) - b * x, Math.sin(z) - b * y, Math.sin(x) - b * z],
  // At 0.2 the path can settle on one lopsided lobe, so stay a little below
  quiet: [0.19, 0, 0, 0],
  bright: [0.17, 0, 0, 0],
  center: () => [0, 0, 0],
  scale: 0.8,
  timeScale: 2.4,
  bounds: 20,
  speedRef: 0.8,
  zUp: false,
  start: [0.1, 0, 0],
}

export const HALVORSEN: AttractorDef = {
  name: 'Halvorsen',
  kind: 3,
  // k = (a, -, -, -)
  field: ([x, y, z], [a]) => [
    -a * x - 4 * y - 4 * z - y * y,
    -a * y - 4 * z - 4 * x - z * z,
    -a * z - 4 * x - 4 * y - x * x,
  ],
  quiet: [1.89, 0, 0, 0],
  bright: [1.6, 0, 0, 0],
  center: () => [-3, -3, -3],
  scale: 0.32,
  timeScale: 0.5,
  bounds: 40,
  speedRef: 30,
  zUp: false,
  start: [-1.48, -1.51, 2.04],
}

export const ATTRACTORS: readonly AttractorDef[] = [LORENZ, AIZAWA, THOMAS, HALVORSEN]

/** Parameters for a spectral centroid of 0 (all bass) to 1 (all treble). */
export function attractorParams(def: AttractorDef, centroid: number, out?: Params): Params {
  const t = Math.min(1, Math.max(0, centroid))
  const p = out ?? ([0, 0, 0, 0] as Params)
  for (let i = 0; i < 4; i++) p[i] = def.quiet[i] + (def.bright[i] - def.quiet[i]) * t
  return p
}

/**
 * The same track always gets the same shape, so a song has a look of its own. With no track
 * (or before one loads) it starts on Lorenz, the best known of them.
 */
export function attractorForTrack(id: string | number | null | undefined): AttractorDef {
  if (id === null || id === undefined) return LORENZ
  const s = String(id)
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return ATTRACTORS[(h >>> 0) % ATTRACTORS.length]
}

/**
 * How fast particles move along the shape, as a multiple of def.timeScale. Bass drives it and
 * a beat surge (0 to 1, from a spring) adds a short rush. Reduced motion keeps it slow and calm.
 */
export function flowSpeed(
  bass: number,
  mid: number,
  surge: number,
  reducedMotion: boolean
): number {
  if (reducedMotion) return 0.35
  const speed = 0.55 + bass * 0.9 + mid * 0.3 + Math.max(0, surge) * 0.8
  return Math.min(speed, MAX_FLOW_SPEED)
}
export const MAX_FLOW_SPEED = 2.2

/** One midpoint (RK2) step, the same scheme the shader uses. */
export function stepAttractor(def: AttractorDef, p: Vec3, k: Params, dt: number): Vec3 {
  const a = def.field(p, k)
  const mid: Vec3 = [p[0] + a[0] * dt * 0.5, p[1] + a[1] * dt * 0.5, p[2] + a[2] * dt * 0.5]
  const b = def.field(mid, k)
  return [p[0] + b[0] * dt, p[1] + b[1] * dt, p[2] + b[2] * dt]
}

/**
 * Trace one long path on the attractor and keep `count` points from it, as RGBA floats (xyz
 * and a spare 0). New particles start at random points of this path, so they appear on the
 * shape instead of falling onto it from outside.
 */
export function traceAttractor(
  def: AttractorDef,
  k: Params,
  count: number,
  out?: Float32Array
): Float32Array {
  const data = out ?? new Float32Array(count * 4)
  const dt = TRACE_DT * def.timeScale
  let p: Vec3 = [def.start[0], def.start[1], def.start[2]]
  for (let i = 0; i < TRACE_BURN_IN; i++) p = stepAttractor(def, p, k, dt)
  for (let i = 0; i < count; i++) {
    for (let s = 0; s < TRACE_STEPS_PER_POINT; s++) p = stepAttractor(def, p, k, dt)
    // A path that runs off would fill the seeds with junk; restart it on the shape instead
    if (!isFiniteVec(p) || distance(p, def.center(k)) > def.bounds) p = [...def.start]
    data[i * 4] = p[0]
    data[i * 4 + 1] = p[1]
    data[i * 4 + 2] = p[2]
    data[i * 4 + 3] = 0
  }
  return data
}
/** Steps of 1/60 s each at normal speed */
const TRACE_DT = 1 / 60
const TRACE_BURN_IN = 600
const TRACE_STEPS_PER_POINT = 3

export function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

function isFiniteVec(p: Vec3): boolean {
  return Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2])
}

/**
 * The shader version of every field above, chosen by uKind. Paste into a shader that declares
 * `uniform float uKind;`. Branching on a uniform is cheap: every particle takes the same path.
 */
export const ATTRACTOR_GLSL = /* glsl */ `
  vec3 attractorField(vec3 p, vec4 k) {
    if (uKind < 0.5) {
      return vec3(k.x * (p.y - p.x), p.x * (k.y - p.z) - p.y, p.x * p.y - k.z * p.z);
    } else if (uKind < 1.5) {
      float zb = p.z - k.y;
      float r2 = p.x * p.x + p.y * p.y;
      return vec3(
        zb * p.x - k.z * p.y,
        k.z * p.x + zb * p.y,
        0.6 + k.x * p.z - p.z * p.z * p.z / 3.0 - r2 * (1.0 + 0.25 * p.z) + k.w * p.z * p.x * p.x * p.x
      );
    } else if (uKind < 2.5) {
      return vec3(sin(p.y) - k.x * p.x, sin(p.z) - k.x * p.y, sin(p.x) - k.x * p.z);
    }
    return vec3(
      -k.x * p.x - 4.0 * p.y - 4.0 * p.z - p.y * p.y,
      -k.x * p.y - 4.0 * p.z - 4.0 * p.x - p.z * p.z,
      -k.x * p.z - 4.0 * p.x - 4.0 * p.y - p.x * p.x
    );
  }
`
