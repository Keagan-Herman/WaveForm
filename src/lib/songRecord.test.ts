import { describe, it, expect } from 'vitest'
import {
  SONG_SLOTS,
  SPECTRUM_BANDS,
  readSlotSpectrum,
  createSongRecord,
  emptySlot,
  readSlot,
  recordFrame,
  seedForTrack,
  slotAt,
  songProgress,
  songRecordFor,
} from './songRecord'

const live = (v: number) => ({ bass: v, mid: v, treble: v, flux: v, centroid: v })

describe('songRecord', () => {
  it('maps playback to a slot and clamps the ends', () => {
    expect(songProgress(15, 30)).toBe(0.5)
    expect(songProgress(40, 30)).toBe(1)
    expect(songProgress(5, 0)).toBe(0)
    expect(songProgress(Number.NaN, 30)).toBe(0)
    expect(slotAt(0)).toBe(0)
    expect(slotAt(1)).toBe(SONG_SLOTS - 1)
    expect(slotAt(0.5)).toBe(SONG_SLOTS / 2)
  })

  it('keeps a running average per slot, whatever the frame rate', () => {
    const r = createSongRecord('a')
    recordFrame(r, 0.1, live(0.2), false)
    recordFrame(r, 0.1, live(0.6), true)
    recordFrame(r, 0.1, live(0.4), false)
    const s = readSlot(r, slotAt(0.1), emptySlot())
    expect(s.heard).toBe(true)
    expect(s.bass).toBeCloseTo(0.4)
    expect(s.beats).toBe(1)
  })

  it('gives a skipped slot a quiet stand-in that is the same every time for a track', () => {
    const a = readSlot(createSongRecord('t'), 40, emptySlot())
    const b = readSlot(createSongRecord('t'), 40, emptySlot())
    const c = readSlot(createSongRecord('other'), 40, emptySlot())
    expect(a.heard).toBe(false)
    expect(a).toEqual(b)
    expect(a.bass).toBeLessThan(0.5)
    expect(a.bass === c.bass && a.treble === c.treble).toBe(false)
  })

  it('seeds by track id text and keeps one recording per track', () => {
    expect(seedForTrack(123)).toBe(seedForTrack('123'))
    const first = songRecordFor('keep')
    expect(songRecordFor('keep')).toBe(first)
    for (let i = 0; i < 20; i++) songRecordFor(`other-${i}`)
    expect(songRecordFor('keep')).not.toBe(first)
  })
  it('averages a spectrum per slot, and shapes one for a slot heard without it', () => {
    const r = createSongRecord('spec')
    recordFrame(r, 0.2, live(0.5), false, new Float32Array(SPECTRUM_BANDS).fill(0.2))
    recordFrame(r, 0.2, live(0.5), false, new Float32Array(SPECTRUM_BANDS).fill(0.6))
    const out = new Float32Array(SPECTRUM_BANDS)
    readSlotSpectrum(r, slotAt(0.2), out)
    expect(out[0]).toBeCloseTo(0.4)
    expect(out[SPECTRUM_BANDS - 1]).toBeCloseTo(0.4)

    recordFrame(r, 0.6, { bass: 0.9, mid: 0.1, treble: 0, flux: 0, centroid: 0.2 }, false)
    readSlotSpectrum(r, slotAt(0.6), out)
    expect(out[1]).toBeGreaterThan(out[SPECTRUM_BANDS - 2])
    for (const v of out) expect(v >= 0 && v <= 1).toBe(true)
  })
})
