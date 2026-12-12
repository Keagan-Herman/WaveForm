import { describe, it, expect } from 'vitest'
import { SONG_SLOTS, SPECTRUM_BANDS, createSongRecord, recordFrame } from './songRecord'
import { createLandscapeMap, levelToHeight, syncLandscape } from './songLandscape'

const live = { bass: 0.5, mid: 0.5, treble: 0.5, flux: 0.1, centroid: 0.5 }
const at = (slot: number) => (slot + 0.5) / SONG_SLOTS

describe('songLandscape', () => {
  it('maps levels to heights that rise and stay in a byte', () => {
    expect(levelToHeight(0)).toBe(0)
    expect(levelToHeight(1)).toBe(255)
    expect(levelToHeight(-3)).toBe(0)
    let previous = -1
    for (let l = 0; l <= 1; l += 0.05) {
      const h = levelToHeight(l)
      expect(h).toBeGreaterThanOrEqual(previous)
      previous = h
    }
  })

  it('writes the spectrum into its column, low band in the first row', () => {
    const r = createSongRecord('a')
    const spectrum = new Float32Array(SPECTRUM_BANDS).map((_, b) => (b === 0 ? 0.9 : 0.1))
    recordFrame(r, at(10), live, false, spectrum)
    const map = createLandscapeMap()
    expect(syncLandscape(r, map, 10)).toBe(true)
    expect(map.heights[0 * SONG_SLOTS + 10]).toBeGreaterThan(200)
    expect(map.heights[5 * SONG_SLOTS + 10]).toBe(0)
  })

  it('only rewrites a column when its slot hears more', () => {
    const r = createSongRecord('b')
    const map = createLandscapeMap()
    syncLandscape(r, map, 20)
    expect(syncLandscape(r, map, 20)).toBe(false)
    recordFrame(r, at(20), live, false, new Float32Array(SPECTRUM_BANDS).fill(0.8))
    expect(syncLandscape(r, map, 20)).toBe(true)
    expect(map.heights[3 * SONG_SLOTS + 20]).toBeGreaterThan(200)
  })

  it('gives skipped columns a shape, and leaves columns ahead of the playhead alone', () => {
    const r = createSongRecord('c')
    const map = createLandscapeMap()
    syncLandscape(r, map, 50)
    let filled = 0
    for (let b = 0; b < SPECTRUM_BANDS; b++) filled += map.heights[b * SONG_SLOTS + 30]
    expect(filled).toBeGreaterThan(0)
    for (let b = 0; b < SPECTRUM_BANDS; b++) expect(map.heights[b * SONG_SLOTS + 51]).toBe(0)
    expect(map.written[51]).toBe(0)
  })
})
