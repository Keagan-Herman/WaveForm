/**
 * songSkyline.ts
 *
 * Turns a song's recording (songRecord.ts) into a city. The song is split into lots along a
 * street, left to right; each lot holds one building per row, and each row listens to its own
 * part of the spectrum: the back row to the bass, the front row to the treble. A loud lot
 * raises tall towers, a quiet one low blocks. Beats in a lot put an antenna on its tallest
 * building, and bright, busy sound lights more windows.
 *
 * The street layout (where each building stands and how wide it is) comes from the track's
 * seed alone, so the same song always builds the same city. Heights and lights come from what
 * was heard, and a lot is worked out again whenever its slots hear more frames.
 */

import {
  SONG_SLOTS,
  SPECTRUM_BANDS,
  emptySlot,
  readSlot,
  readSlotSpectrum,
  seededRandom,
  type SongRecord,
} from './songRecord'

export const SKYLINE = {
  /** Lots along the street; each covers SONG_SLOTS / LOTS slots of the song */
  LOTS: 60,
  /** Buildings per lot, back to front */
  ROWS: 4,
  /** Tallest a building in each row can be, as a share of the tallest tower */
  ROW_CAP: [1, 0.8, 0.6, 0.42],
  /** Shortest a built building is, as a share of its row's cap */
  MIN_HEIGHT: 0.12,
  /** Band levels rarely reach the ends of 0 to 1, so spread the useful part over the range */
  LEVEL_FLOOR: 0.12,
  LEVEL_CEILING: 0.75,
  /** Slots between one row of a lot rising and the next, so a lot builds back to front */
  ROW_STAGGER: 0.35,
} as const

export const SLOTS_PER_LOT = SONG_SLOTS / SKYLINE.LOTS
export const BUILDINGS = SKYLINE.LOTS * SKYLINE.ROWS

export interface SkylineCity {
  /** Per building, index lot * ROWS + row. Layout from the seed, 0 to 1 across the street. */
  x: Float32Array
  /** Row position, 0 at the back to ROWS - 1 at the front, with a little jitter */
  z: Float32Array
  /** Share of the lot's width and of a row's depth the building takes */
  width: Float32Array
  depth: Float32Array
  /** Per building: 0 to 1 of the tallest tower, 0 until its lot is reached */
  height: Float32Array
  /** Share of windows lit, 0 to 1 */
  lit: Float32Array
  /** Slot of the song at which the building starts to rise */
  birth: Float32Array
  /** Per lot: antenna length, 0 to 1 (0 for none), on building antennaAt */
  antenna: Float32Array
  antennaAt: Uint16Array
  /** Per lot: the frame count it was last worked out at, plus one; 0 if never */
  written: Int32Array
}

export function createSkyline(seed: number): SkylineCity {
  const { LOTS, ROWS, ROW_STAGGER } = SKYLINE
  const city: SkylineCity = {
    x: new Float32Array(BUILDINGS),
    z: new Float32Array(BUILDINGS),
    width: new Float32Array(BUILDINGS),
    depth: new Float32Array(BUILDINGS),
    height: new Float32Array(BUILDINGS),
    lit: new Float32Array(BUILDINGS),
    birth: new Float32Array(BUILDINGS),
    antenna: new Float32Array(LOTS),
    antennaAt: new Uint16Array(LOTS),
    written: new Int32Array(LOTS),
  }
  const rand = seededRandom(seed ^ 0x51c0ffee)
  for (let lot = 0; lot < LOTS; lot++) {
    for (let row = 0; row < ROWS; row++) {
      const i = lot * ROWS + row
      const width = 0.55 + rand() * 0.35
      // Shift within the lot by up to the space the building leaves free
      const shift = (rand() - 0.5) * (1 - width)
      city.x[i] = (lot + 0.5 + shift) / LOTS
      city.z[i] = row + (rand() - 0.5) * 0.25
      city.width[i] = width
      city.depth[i] = 0.5 + rand() * 0.3
      city.birth[i] = lot * SLOTS_PER_LOT + row * ROW_STAGGER
    }
    city.antennaAt[lot] = lot * ROWS
  }
  return city
}

function spread(level: number): number {
  const { LEVEL_FLOOR, LEVEL_CEILING } = SKYLINE
  const t = Math.min(1, Math.max(0, (level - LEVEL_FLOOR) / (LEVEL_CEILING - LEVEL_FLOOR)))
  return t * t * (3 - 2 * t)
}

const spectrum = new Float32Array(SPECTRUM_BANDS)
const rowLevels = new Float32Array(SKYLINE.ROWS)
const slot = emptySlot()

/** Work out one lot's heights, lights and antenna from the slots heard so far (up to lastSlot). */
function buildLot(record: SongRecord, city: SkylineCity, lot: number, lastSlot: number): void {
  const { ROWS, ROW_CAP, MIN_HEIGHT } = SKYLINE
  const first = lot * SLOTS_PER_LOT
  const last = Math.min(first + SLOTS_PER_LOT - 1, lastSlot)
  const count = last - first + 1
  const bandsPerRow = SPECTRUM_BANDS / ROWS

  rowLevels.fill(0)
  let beats = 0
  let bright = 0
  for (let s = first; s <= last; s++) {
    readSlotSpectrum(record, s, spectrum)
    for (let r = 0; r < ROWS; r++) {
      let sum = 0
      for (let b = r * bandsPerRow; b < (r + 1) * bandsPerRow; b++) sum += spectrum[b]
      // Loudest moment in the lot sets the height, so one big hit still makes a tower
      rowLevels[r] = Math.max(rowLevels[r], sum / bandsPerRow)
    }
    readSlot(record, s, slot)
    beats += slot.beats
    bright += Math.min(1, slot.treble * 1.3 + slot.flux * 2)
  }
  bright /= count

  // The street does not change, but a little height jitter per lot keeps rows from lining up
  const rand = seededRandom(record.seed ^ Math.imul(lot + 1, 0x2545f491))
  let tallest = 0
  let tallestRow = 0
  for (let r = 0; r < ROWS; r++) {
    const i = lot * ROWS + r
    const level = spread(rowLevels[r])
    const jitter = 0.85 + rand() * 0.3
    const h = Math.min(1, ROW_CAP[r] * (MIN_HEIGHT + (1 - MIN_HEIGHT) * level) * jitter)
    city.height[i] = h
    city.lit[i] = Math.min(1, 0.15 + 0.75 * bright + rand() * 0.1)
    if (h > tallest) {
      tallest = h
      tallestRow = r
    }
  }
  city.antennaAt[lot] = lot * ROWS + tallestRow
  city.antenna[lot] = beats > 0 ? Math.min(1, 0.35 + 0.15 * beats) : 0
}

/**
 * Work out every lot up to and including the one that holds currentSlot whose slots have
 * changed since it was last worked out. Returns true if anything may have changed.
 */
export function syncSkyline(record: SongRecord, city: SkylineCity, currentSlot: number): boolean {
  const lastSlot = Math.min(SONG_SLOTS - 1, Math.max(-1, Math.floor(currentSlot)))
  if (lastSlot < 0) return false
  const lastLot = Math.floor(lastSlot / SLOTS_PER_LOT)
  let changed = false
  for (let lot = 0; lot <= lastLot; lot++) {
    const first = lot * SLOTS_PER_LOT
    const last = Math.min(first + SLOTS_PER_LOT - 1, lastSlot)
    // The stamp counts heard frames and how far into the lot playback has reached
    let stamp = last - first + 1
    for (let s = first; s <= last; s++) stamp += record.frames[s] + record.spectrumFrames[s]
    if (city.written[lot] === stamp) continue
    city.written[lot] = stamp
    buildLot(record, city, lot, lastSlot)
    changed = true
  }
  return changed
}
