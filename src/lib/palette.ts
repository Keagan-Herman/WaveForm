/**
 * palette.ts
 *
 * Picks the main colours of an album cover in OKLab, a colour space where equal distances look
 * like equal differences. The old extraction voted on a single HSL hue and derived every other
 * colour by tinting it, so a cover with two strong colours only ever showed one.
 *
 * extractSwatches() returns up to five colours, most prominent first. Colourful pixels count
 * for more than grey ones, so a small red accent on a white cover still makes the list.
 * toGlowSwatch() then pushes a swatch into a range that reads well as light in the 3D scene.
 */

export interface Oklab {
  L: number
  a: number
  b: number
}

export interface Oklch {
  L: number
  C: number
  h: number
}

// ─── conversions (Björn Ottosson's OKLab) ────────────────────────────────

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055)

export function rgbToOklab(r: number, g: number, b: number): Oklab {
  const lr = toLinear(r / 255)
  const lg = toLinear(g / 255)
  const lb = toLinear(b / 255)
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  }
}

/** Linear sRGB, unclamped, so callers can tell when a colour is out of gamut. */
function oklabToLinearRgb({ L, a, b }: Oklab): [number, number, number] {
  const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3)
  const m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3)
  const s = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3)
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}

export const toOklch = ({ L, a, b }: Oklab): Oklch => ({
  L,
  C: Math.hypot(a, b),
  h: Math.atan2(b, a),
})

export const fromOklch = ({ L, C, h }: Oklch): Oklab => ({
  L,
  a: C * Math.cos(h),
  b: C * Math.sin(h),
})

const inGamut = (rgb: [number, number, number]) => rgb.every(c => c >= -1e-4 && c <= 1 + 1e-4)

/** Hex for an OKLab colour, lowering chroma (keeping hue and lightness) until it fits sRGB. */
export function oklabToHex(colour: Oklab): string {
  const lch = toOklch(colour)
  let rgb = oklabToLinearRgb(colour)
  if (!inGamut(rgb)) {
    let lo = 0
    let hi = lch.C
    for (let i = 0; i < 20; i++) {
      const mid = (lo + hi) / 2
      if (inGamut(oklabToLinearRgb(fromOklch({ ...lch, C: mid })))) lo = mid
      else hi = mid
    }
    rgb = oklabToLinearRgb(fromOklch({ ...lch, C: lo }))
  }
  return (
    '#' +
    rgb
      .map(c =>
        Math.round(toGamma(Math.min(1, Math.max(0, c))) * 255)
          .toString(16)
          .padStart(2, '0')
      )
      .join('')
  )
}

export function hexToOklab(hex: string): Oklab {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16)
  return rgbToOklab((n >> 16) & 255, (n >> 8) & 255, n & 255)
}

const distance = (p: Oklab, q: Oklab) => Math.hypot(p.L - q.L, p.a - q.a, p.b - q.b)

// ─── extraction ──────────────────────────────────────────────────────────

const MAX_SWATCHES = 5
const CLUSTERS = 8
const ITERATIONS = 8
/** Clusters closer than this (in OKLab) are treated as the same colour. */
const MERGE_DISTANCE = 0.07

interface Cluster {
  centre: Oklab
  weight: number
}

/**
 * Up to five hex colours from RGBA pixel data (as from getImageData), most prominent first.
 * Deterministic: the same image always gives the same palette.
 */
export function extractSwatches(rgba: Uint8ClampedArray, max = MAX_SWATCHES): string[] {
  const points: Oklab[] = []
  const weights: number[] = []
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] < 128) continue
    const p = rgbToOklab(rgba[i], rgba[i + 1], rgba[i + 2])
    points.push(p)
    // Chroma counts heavily, so colour wins over large grey or black areas, but greys
    // still get a say when a cover has nothing else.
    weights.push(0.15 + Math.hypot(p.a, p.b) * 6)
  }
  if (points.length === 0) return []

  // Seed: heaviest point first, then repeatedly the point farthest from every seed so far
  // (weighted), so distinct colours each get a cluster.
  const centres: Oklab[] = []
  let first = 0
  for (let i = 1; i < points.length; i++) if (weights[i] > weights[first]) first = i
  centres.push({ ...points[first] })
  const nearest = points.map(p => distance(p, centres[0]))
  while (centres.length < Math.min(CLUSTERS, points.length)) {
    let best = -1
    let bestScore = 0
    for (let i = 0; i < points.length; i++) {
      const score = nearest[i] * weights[i]
      if (score > bestScore) {
        bestScore = score
        best = i
      }
    }
    if (best < 0) break
    centres.push({ ...points[best] })
    for (let i = 0; i < points.length; i++) {
      nearest[i] = Math.min(nearest[i], distance(points[i], centres[centres.length - 1]))
    }
  }

  // Weighted k-means
  const assignment = new Int32Array(points.length)
  let clusters: Cluster[] = []
  for (let iter = 0; iter < ITERATIONS; iter++) {
    for (let i = 0; i < points.length; i++) {
      let bestJ = 0
      let bestD = Infinity
      for (let j = 0; j < centres.length; j++) {
        const d = distance(points[i], centres[j])
        if (d < bestD) {
          bestD = d
          bestJ = j
        }
      }
      assignment[i] = bestJ
    }
    const sums = centres.map(() => ({ L: 0, a: 0, b: 0, w: 0 }))
    for (let i = 0; i < points.length; i++) {
      const s = sums[assignment[i]]
      const w = weights[i]
      s.L += points[i].L * w
      s.a += points[i].a * w
      s.b += points[i].b * w
      s.w += w
    }
    clusters = []
    sums.forEach((s, j) => {
      if (s.w > 0) centres[j] = { L: s.L / s.w, a: s.a / s.w, b: s.b / s.w }
      clusters.push({ centre: centres[j], weight: s.w })
    })
  }

  // Merge near-duplicates into the heavier one, then rank
  clusters.sort((p, q) => q.weight - p.weight)
  const kept: Cluster[] = []
  for (const c of clusters) {
    if (c.weight <= 0) continue
    const twin = kept.find(k => distance(k.centre, c.centre) < MERGE_DISTANCE)
    if (twin) twin.weight += c.weight
    else kept.push({ centre: c.centre, weight: c.weight })
  }
  kept.sort((p, q) => q.weight - p.weight)
  return kept.slice(0, max).map(c => oklabToHex(c.centre))
}

/**
 * A version of a swatch that works as light in the scene: never too dark to see, never so light
 * it is just white, and with enough chroma to read as a colour. Near-greys stay grey.
 */
export function toGlowSwatch(hex: string): string {
  const lch = toOklch(hexToOklab(hex))
  const L = Math.min(0.82, Math.max(0.62, lch.L))
  const C = lch.C < 0.03 ? lch.C : Math.max(0.1, lch.C)
  return oklabToHex(fromOklch({ L, C, h: lch.h }))
}

/**
 * Glow swatches for the scene: the first is the given main colour, followed by the most
 * prominent cover colours that differ from it. Always at least two entries.
 */
export function glowSwatches(mainHex: string, swatches: string[], fallbackHex: string): string[] {
  const main = toGlowSwatch(mainHex)
  const out = [main]
  for (const s of swatches) {
    const glow = toGlowSwatch(s)
    if (out.every(o => distance(hexToOklab(o), hexToOklab(glow)) >= MERGE_DISTANCE * 1.5)) {
      out.push(glow)
    }
    if (out.length >= MAX_SWATCHES) break
  }
  if (out.length < 2) out.push(toGlowSwatch(fallbackHex))
  return out
}

/**
 * How far the scene's glow colour moves from the accent toward the cover's second colour,
 * given brightness (spectral centroid, 0 to 1). Bass-heavy passages stay on the accent;
 * bright, trebly ones lean up to 70% toward the second colour.
 */
export function brightnessShift(centroid: number): number {
  const t = Math.min(1, Math.max(0, (centroid - 0.35) / 0.4))
  return t * t * (3 - 2 * t) * 0.7
}
