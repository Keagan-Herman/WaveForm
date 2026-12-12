import { describe, it, expect } from 'vitest'
import { SONG_SLOTS, SPECTRUM_BANDS, createSongRecord, recordFrame } from './songRecord'
import { BUILDINGS, SKYLINE, SLOTS_PER_LOT, createSkyline, syncSkyline } from './songSkyline'

const live = { bass: 0.5, mid: 0.5, treble: 0.5, flux: 0.1, centroid: 0.5 }
const at = (slot: number) => (slot + 0.5) / SONG_SLOTS
const flat = (level: number) => new Float32Array(SPECTRUM_BANDS).fill(level)

describe('songSkyline', () => {
  it('lays out the same street for the same seed, inside its lots', () => {
    const a = createSkyline(42)
    const b = createSkyline(42)
    expect(Array.from(a.x)).toEqual(Array.from(b.x))
    for (let i = 0; i < BUILDINGS; i++) {
      const lot = Math.floor(i / SKYLINE.ROWS)
      const half = a.width[i] / 2 / SKYLINE.LOTS
      expect(a.x[i] - half).toBeGreaterThanOrEqual(lot / SKYLINE.LOTS - 1e-6)
      expect(a.x[i] + half).toBeLessThanOrEqual((lot + 1) / SKYLINE.LOTS + 1e-6)
    }
  })

  it('builds nothing before the song starts and only up to the playhead', () => {
    const r = createSongRecord('a')
    const city = createSkyline(r.seed)
    expect(syncSkyline(r, city, -1)).toBe(false)
    syncSkyline(r, city, 10)
    const reachedLot = Math.floor(10 / SLOTS_PER_LOT)
    expect(city.height[reachedLot * SKYLINE.ROWS]).toBeGreaterThan(0)
    expect(city.height[(reachedLot + 1) * SKYLINE.ROWS]).toBe(0)
  })

  it('raises taller towers for louder lots', () => {
    const r = createSongRecord('b')
    for (let s = 0; s < SLOTS_PER_LOT; s++) recordFrame(r, at(s), live, false, flat(0.05))
    for (let s = SLOTS_PER_LOT; s < 2 * SLOTS_PER_LOT; s++)
      recordFrame(r, at(s), live, false, flat(0.9))
    const city = createSkyline(r.seed)
    syncSkyline(r, city, 2 * SLOTS_PER_LOT - 1)
    expect(city.height[SKYLINE.ROWS]).toBeGreaterThan(city.height[0] * 2)
    expect(city.height[SKYLINE.ROWS]).toBeLessThanOrEqual(1)
  })

  it('puts an antenna only on lots that heard a beat, on the tallest building', () => {
    const r = createSongRecord('c')
    recordFrame(r, at(0), live, true, flat(0.5))
    recordFrame(r, at(SLOTS_PER_LOT), live, false, flat(0.5))
    const city = createSkyline(r.seed)
    syncSkyline(r, city, SLOTS_PER_LOT)
    expect(city.antenna[0]).toBeGreaterThan(0)
    expect(city.antenna[1]).toBe(0)
    const tallest = city.antennaAt[0]
    for (let row = 0; row < SKYLINE.ROWS; row++) {
      expect(city.height[tallest]).toBeGreaterThanOrEqual(city.height[row])
    }
  })

  it('only works a lot out again when it hears more', () => {
    const r = createSongRecord('d')
    const city = createSkyline(r.seed)
    syncSkyline(r, city, 5)
    expect(syncSkyline(r, city, 5)).toBe(false)
    recordFrame(r, at(5), live, false, flat(0.9))
    expect(syncSkyline(r, city, 5)).toBe(true)
  })
})
