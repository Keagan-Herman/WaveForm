import { describe, it, expect } from 'vitest'
import {
  AIZAWA,
  ATTRACTORS,
  LORENZ,
  MAX_FLOW_SPEED,
  THOMAS,
  attractorForTrack,
  attractorParams,
  distance,
  flowSpeed,
  stepAttractor,
  traceAttractor,
  type Vec3,
} from './attractors'

function seeded(seed: number) {
  let s = seed
  return () => {
    s = (s * 16807) % 2147483647
    return (s - 1) / 2147483646
  }
}

describe('fields', () => {
  it('match the textbook formulas at a known point', () => {
    expect(LORENZ.field([1, 2, 3], [10, 28, 8 / 3, 0])).toEqual([10, 23, 2 - 8])
    const [tx, ty, tz] = THOMAS.field([0, Math.PI / 2, 0], [0.2, 0, 0, 0])
    expect(tx).toBeCloseTo(1)
    expect(ty).toBeCloseTo(-0.2 * (Math.PI / 2))
    expect(tz).toBeCloseTo(0)
    // Aizawa at the origin: only the constant c = 0.6 is left in z
    expect(AIZAWA.field([0, 0, 0], [0.95, 0.7, 3.5, 0.1])).toEqual([-0, 0, 0.6])
  })

  it('has a unique shader index for each attractor', () => {
    expect(new Set(ATTRACTORS.map(a => a.kind)).size).toBe(ATTRACTORS.length)
    ATTRACTORS.forEach((a, i) => expect(a.kind).toBe(i))
  })
})

describe('attractorParams', () => {
  it('runs from the quiet set to the bright set and clamps outside 0 to 1', () => {
    expect(attractorParams(LORENZ, 0)).toEqual(LORENZ.quiet)
    expect(attractorParams(LORENZ, 1)).toEqual(LORENZ.bright)
    expect(attractorParams(LORENZ, 5)).toEqual(LORENZ.bright)
    expect(attractorParams(LORENZ, -1)).toEqual(LORENZ.quiet)
    expect(attractorParams(LORENZ, 0.5)[1]).toBeCloseTo(29)
  })

  it('fills a passed array instead of allocating', () => {
    const out: [number, number, number, number] = [0, 0, 0, 0]
    expect(attractorParams(THOMAS, 0.5, out)).toBe(out)
  })
})

describe('stability', () => {
  // The shader steps once a frame with dt = frame time * timeScale * speed, frame time capped at
  // 1/30 s. Check the worst case at both ends of the music's range: particles started on the
  // shape (with a little jitter, as respawns get) must stay inside bounds for a long run.
  for (const def of ATTRACTORS) {
    for (const centroid of [0, 1]) {
      it(`${def.name} stays bounded at the largest step (centroid ${centroid})`, () => {
        const k = attractorParams(def, centroid)
        const seeds = traceAttractor(def, k, 400)
        const dt = (1 / 30) * def.timeScale * MAX_FLOW_SPEED
        const random = seeded(7 + centroid)
        for (let i = 0; i < 400; i += 8) {
          let p: Vec3 = [
            seeds[i * 4] + ((random() - 0.5) * 0.02) / def.scale,
            seeds[i * 4 + 1] + ((random() - 0.5) * 0.02) / def.scale,
            seeds[i * 4 + 2] + ((random() - 0.5) * 0.02) / def.scale,
          ]
          for (let s = 0; s < 1500; s++) p = stepAttractor(def, p, k, dt)
          expect(Number.isFinite(p[0] + p[1] + p[2])).toBe(true)
          expect(distance(p, def.center(k))).toBeLessThan(def.bounds)
        }
      })
    }
  }
})

describe('traceAttractor', () => {
  it('fills RGBA slots with points inside bounds that are not all the same', () => {
    for (const def of ATTRACTORS) {
      const k = attractorParams(def, 0.5)
      const data = traceAttractor(def, k, 256)
      expect(data.length).toBe(256 * 4)
      let spread = 0
      for (let i = 0; i < 256; i++) {
        const p: Vec3 = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]]
        expect(distance(p, def.center(k))).toBeLessThan(def.bounds)
        expect(data[i * 4 + 3]).toBe(0)
        spread = Math.max(spread, distance(p, [data[0], data[1], data[2]]))
      }
      // On screen the shape is several world units across
      expect(spread * def.scale).toBeGreaterThan(2)
    }
  })

  it('reuses a passed buffer', () => {
    const buf = new Float32Array(16 * 4)
    expect(traceAttractor(THOMAS, THOMAS.quiet, 16, buf)).toBe(buf)
  })
})

describe('attractorForTrack', () => {
  it('gives the same shape for the same track', () => {
    expect(attractorForTrack(3135556)).toBe(attractorForTrack('3135556'))
    expect(attractorForTrack('local-abc')).toBe(attractorForTrack('local-abc'))
  })

  it('starts on Lorenz with no track', () => {
    expect(attractorForTrack(null)).toBe(LORENZ)
    expect(attractorForTrack(undefined)).toBe(LORENZ)
  })

  it('uses every shape across a spread of tracks', () => {
    const seen = new Set<string>()
    for (let id = 1000; id < 1100; id++) seen.add(attractorForTrack(id).name)
    expect(seen.size).toBe(ATTRACTORS.length)
  })
})

describe('flowSpeed', () => {
  it('rises with bass and never passes the cap the stability tests use', () => {
    expect(flowSpeed(1, 0, 0, false)).toBeGreaterThan(flowSpeed(0, 0, 0, false))
    expect(flowSpeed(1, 1, 1, false)).toBe(MAX_FLOW_SPEED)
    expect(flowSpeed(0, 0, -1, false)).toBeCloseTo(0.55)
  })

  it('stays slow and steady with reduced motion', () => {
    expect(flowSpeed(1, 1, 1, true)).toBe(flowSpeed(0, 0, 0, true))
    expect(flowSpeed(1, 1, 1, true)).toBeLessThan(flowSpeed(0, 0, 0, false))
  })
})
