/**
 * treeGrowth.ts
 *
 * Grows a tree from a song, one slot of the song at a time (see songRecord.ts). Pure and
 * deterministic: the same slots in the same order always give the same tree, so a track keeps
 * its tree when the listener leaves the mode and comes back.
 *
 * What the music does to it:
 * - Loudness (bass and mid) sets how much grows in each part of the song
 * - Each beat forks a branch
 * - Mids lengthen new growth; flux (sudden change) makes it wander
 * - Brighter sound (the centroid) opens the angle of new forks
 * - Treble puts out blossoms
 *
 * The tree never outgrows its buffers: every slot gets a share of what is left, so it uses
 * about all of them by the song's end, whatever the song's length.
 */

import { SONG_SLOTS, readSlot, emptySlot, seededRandom, type SongRecord } from './songRecord'

export type Vec3 = [number, number, number]

export interface TreeLimits {
  segments: number
  blossoms: number
}

export interface TreeBuffers {
  limits: TreeLimits
  /** Per segment: start point (xyz), unit direction (xyz), length, radius, birth, depth */
  segStart: Float32Array
  segDir: Float32Array
  segLength: Float32Array
  segRadius: Float32Array
  segBirth: Float32Array
  segDepth: Float32Array
  segCount: number
  /** Per blossom: position (xyz), birth, size, tone (0 to 1) */
  blossomPos: Float32Array
  blossomBirth: Float32Array
  blossomSize: Float32Array
  blossomTone: Float32Array
  blossomCount: number
  /** Box around everything grown so far */
  min: Vec3
  max: Vec3
}

interface Tip {
  pos: Vec3
  dir: Vec3
  radius: number
  depth: number
}

export interface TreeGrower {
  buffers: TreeBuffers
  /** Slots grown so far; slot i is grown once playback has passed its end */
  slotsGrown: number
  tips: Tip[]
  rand: () => number
  segCarry: number
  blossomCarry: number
}

export const TREE = {
  TRUNK_RADIUS: 0.09,
  BASE_LENGTH: 0.45,
  LENGTH_DECAY: 0.88,
  RADIUS_TAPER: 0.965,
  CHILD_RADIUS: 0.72,
  MIN_RADIUS: 0.012,
  MAX_DEPTH: 10,
  /** Tips growing at once; past this the oldest ends in a blossom */
  MAX_TIPS: 56,
  /** Pull of new growth toward the sky, and out from the trunk */
  UP_PULL: 0.12,
  OUT_PULL: 0.05,
  /** The trunk grows this high before anything forks off it */
  TRUNK_HEIGHT: 1.6,
  /** Chance a step forks with no beat behind it */
  BASE_FORK: 0.08,
}

export function createTreeGrower(seed: number, limits: TreeLimits): TreeGrower {
  const s = Math.max(1, limits.segments)
  const b = Math.max(1, limits.blossoms)
  return {
    buffers: {
      limits: { segments: s, blossoms: b },
      segStart: new Float32Array(s * 3),
      segDir: new Float32Array(s * 3),
      segLength: new Float32Array(s),
      segRadius: new Float32Array(s),
      segBirth: new Float32Array(s),
      segDepth: new Float32Array(s),
      segCount: 0,
      blossomPos: new Float32Array(b * 3),
      blossomBirth: new Float32Array(b),
      blossomSize: new Float32Array(b),
      blossomTone: new Float32Array(b),
      blossomCount: 0,
      min: [0, 0, 0],
      max: [0, 0, 0],
    },
    slotsGrown: 0,
    tips: [{ pos: [0, 0, 0], dir: [0, 1, 0], radius: TREE.TRUNK_RADIUS, depth: 0 }],
    rand: seededRandom(seed),
    segCarry: 0,
    blossomCarry: 0,
  }
}

function normalise(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2])
  if (l < 1e-9) return [0, 1, 0]
  return [v[0] / l, v[1] / l, v[2] / l]
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/** A random unit vector, evenly over the sphere */
function randomUnit(rand: () => number): Vec3 {
  const z = rand() * 2 - 1
  const a = rand() * Math.PI * 2
  const r = Math.sqrt(1 - z * z)
  return [r * Math.cos(a), r * Math.sin(a), z]
}

/** Rotate v by angle about a random axis at right angles to it */
function fork(v: Vec3, angle: number, rand: () => number): Vec3 {
  let axis = cross(v, randomUnit(rand))
  if (Math.hypot(axis[0], axis[1], axis[2]) < 1e-3) axis = cross(v, [1, 0, 0])
  axis = normalise(axis)
  // Rodrigues' rotation; axis is perpendicular to v, so the (axis . v) term is zero
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  const k = cross(axis, v)
  return normalise([v[0] * c + k[0] * s, v[1] * c + k[1] * s, v[2] * c + k[2] * s])
}

function grow(b: TreeBuffers, p: Vec3) {
  for (let i = 0; i < 3; i++) {
    if (p[i] < b.min[i]) b.min[i] = p[i]
    if (p[i] > b.max[i]) b.max[i] = p[i]
  }
}

function addBlossom(g: TreeGrower, pos: Vec3, birth: number, size: number, tone: number) {
  const b = g.buffers
  if (b.blossomCount >= b.limits.blossoms) return
  const i = b.blossomCount++
  b.blossomPos[i * 3] = pos[0]
  b.blossomPos[i * 3 + 1] = pos[1]
  b.blossomPos[i * 3 + 2] = pos[2]
  b.blossomBirth[i] = birth
  b.blossomSize[i] = size
  b.blossomTone[i] = tone
  grow(b, pos)
}

/** Start a new tip on a random existing branch, for when every tip has ended */
function sprout(g: TreeGrower): Tip | null {
  const b = g.buffers
  if (b.segCount === 0) {
    return { pos: [0, 0, 0], dir: [0, 1, 0], radius: TREE.TRUNK_RADIUS, depth: 0 }
  }
  const i = Math.floor(g.rand() * b.segCount)
  const dir: Vec3 = [b.segDir[i * 3], b.segDir[i * 3 + 1], b.segDir[i * 3 + 2]]
  const len = b.segLength[i]
  const radius = b.segRadius[i] * TREE.CHILD_RADIUS
  const depth = b.segDepth[i] + 1
  if (radius < TREE.MIN_RADIUS || depth > TREE.MAX_DEPTH) return null
  return {
    pos: [
      b.segStart[i * 3] + dir[0] * len,
      b.segStart[i * 3 + 1] + dir[1] * len,
      b.segStart[i * 3 + 2] + dir[2] * len,
    ],
    dir: fork(dir, 0.7, g.rand),
    radius,
    depth,
  }
}

const slot = emptySlot()

/**
 * Grow one slot of the song. Its new growth is born across the next slot's span, so a display
 * that runs one slot behind playback shows it growing in, not appearing at once.
 */
export function growSlot(g: TreeGrower, record: SongRecord): void {
  if (g.slotsGrown >= SONG_SLOTS) return
  const index = g.slotsGrown++
  const f = readSlot(record, index, slot)
  const b = g.buffers
  const rand = g.rand
  const slotsLeft = SONG_SLOTS - index

  const energy = Math.min(1, 0.6 * f.bass + 0.6 * f.mid)
  g.segCarry += ((b.limits.segments - b.segCount) / slotsLeft) * (0.4 + 1.2 * energy)
  const steps = Math.floor(g.segCarry)
  g.segCarry -= steps
  g.blossomCarry +=
    ((b.limits.blossoms - b.blossomCount) / slotsLeft) * (0.2 + 1.8 * Math.min(1, f.treble * 1.5))
  const blossoms = Math.floor(g.blossomCarry)
  g.blossomCarry -= blossoms

  const forkAngle = 0.42 + 0.4 * f.centroid
  const wander = 0.12 + 0.6 * f.flux
  const lengthScale = 0.75 + 0.5 * f.mid
  let forcedForks = f.beats

  for (let n = 0; n < steps && b.segCount < b.limits.segments; n++) {
    const birth = (index + 1 + n / Math.max(1, steps)) / SONG_SLOTS
    let tip = g.tips.shift() ?? null
    for (let tries = 0; !tip && tries < 6; tries++) tip = sprout(g)
    if (!tip) break

    const out = normalise([tip.pos[0], 0, tip.pos[2]])
    const jitter = randomUnit(rand)
    const w = tip.depth === 0 ? wander * 0.25 : wander
    const dir = normalise([
      tip.dir[0] + jitter[0] * w + out[0] * TREE.OUT_PULL * Math.min(1, tip.depth),
      tip.dir[1] + jitter[1] * w + TREE.UP_PULL,
      tip.dir[2] + jitter[2] * w + out[2] * TREE.OUT_PULL * Math.min(1, tip.depth),
    ])
    const length = TREE.BASE_LENGTH * Math.pow(TREE.LENGTH_DECAY, tip.depth) * lengthScale

    const i = b.segCount++
    b.segStart[i * 3] = tip.pos[0]
    b.segStart[i * 3 + 1] = tip.pos[1]
    b.segStart[i * 3 + 2] = tip.pos[2]
    b.segDir[i * 3] = dir[0]
    b.segDir[i * 3 + 1] = dir[1]
    b.segDir[i * 3 + 2] = dir[2]
    b.segLength[i] = length
    b.segRadius[i] = tip.radius
    b.segBirth[i] = birth
    b.segDepth[i] = tip.depth

    const end: Vec3 = [
      tip.pos[0] + dir[0] * length,
      tip.pos[1] + dir[1] * length,
      tip.pos[2] + dir[2] * length,
    ]
    grow(b, tip.pos)
    grow(b, end)

    const next: Tip = { pos: end, dir, radius: tip.radius * TREE.RADIUS_TAPER, depth: tip.depth }

    const trunkStillRising = tip.depth === 0 && end[1] < TREE.TRUNK_HEIGHT
    const forks = !trunkStillRising && (forcedForks > 0 || rand() < TREE.BASE_FORK)
    if (forks) {
      if (forcedForks > 0) forcedForks--
      const childRadius = tip.radius * TREE.CHILD_RADIUS
      if (childRadius >= TREE.MIN_RADIUS && tip.depth < TREE.MAX_DEPTH) {
        g.tips.push({
          pos: end,
          dir: fork(dir, forkAngle, rand),
          radius: childRadius,
          depth: tip.depth + 1,
        })
      }
      // A fork thins the branch it leaves, as on a real tree
      next.radius *= 0.9
      next.depth = Math.min(TREE.MAX_DEPTH, tip.depth + 1)
    }

    if (next.radius < TREE.MIN_RADIUS || next.depth >= TREE.MAX_DEPTH) {
      addBlossom(g, end, birth, 0.6 + f.treble, f.centroid)
    } else {
      g.tips.push(next)
    }

    while (g.tips.length > TREE.MAX_TIPS) {
      const old = g.tips.shift()
      if (old) addBlossom(g, old.pos, birth, 0.6 + f.treble, f.centroid)
    }
  }

  // Blossoms open at the youngest growth: the tips, or the newest segments if none
  for (let n = 0; n < blossoms && b.blossomCount < b.limits.blossoms; n++) {
    const birth = (index + 1 + rand()) / SONG_SLOTS
    let pos: Vec3
    if (g.tips.length > 0) {
      pos = g.tips[Math.floor(rand() * g.tips.length)].pos
    } else if (b.segCount > 0) {
      const i = b.segCount - 1 - Math.floor(rand() * Math.min(b.segCount, 32))
      pos = [b.segStart[i * 3], b.segStart[i * 3 + 1], b.segStart[i * 3 + 2]]
    } else {
      break
    }
    const spread = 0.12
    const j = randomUnit(rand)
    addBlossom(
      g,
      [pos[0] + j[0] * spread, pos[1] + j[1] * spread, pos[2] + j[2] * spread],
      birth,
      0.5 + f.treble * 1.2,
      Math.min(1, Math.max(0, f.centroid + (rand() - 0.5) * 0.2))
    )
  }
}

/** Grow every slot before this one that isn't grown yet. Returns how many were grown. */
export function growUpTo(g: TreeGrower, record: SongRecord, slotsDone: number): number {
  const target = Math.min(SONG_SLOTS, Math.max(0, slotsDone))
  let grown = 0
  while (g.slotsGrown < target) {
    growSlot(g, record)
    grown++
  }
  return grown
}
