import { describe, it, expect } from 'vitest'
import { AudioFeatures } from './AudioFeatures'
import { hzToBin, kneeLogEdges } from './spectrum'

const SAMPLE_RATE = 44100
const BINS = 1024

function spectrumWith(lowHz: number, highHz: number, db: number, base = -100) {
  const s = new Float32Array(BINS).fill(base)
  for (let i = hzToBin(lowHz, SAMPLE_RATE, BINS); i <= hzToBin(highHz, SAMPLE_RATE, BINS); i++) {
    s[i] = db
  }
  return s
}

function settle(features: AudioFeatures, spectrum: Float32Array) {
  let out = features.update(spectrum, SAMPLE_RATE, 0)
  for (let t = 1; t <= 60; t++) out = features.update(spectrum, SAMPLE_RATE, (t * 1000) / 60)
  return out
}

describe('AudioFeatures', () => {
  it('puts a 100 Hz tone in bass only', () => {
    const out = settle(new AudioFeatures(), spectrumWith(90, 110, -30))
    expect(out.bassPower).toBeGreaterThan(0.05)
    expect(out.midPower).toBe(0)
    expect(out.treblePower).toBe(0)
  })

  it('puts a 1 kHz vocal-range tone in mid, not bass', () => {
    const out = settle(new AudioFeatures(), spectrumWith(900, 1100, -30))
    expect(out.bassPower).toBe(0)
    expect(out.midPower).toBeGreaterThan(0)
  })

  it('puts 8 kHz in treble', () => {
    const out = settle(new AudioFeatures(), spectrumWith(7000, 9000, -30))
    expect(out.treblePower).toBeGreaterThan(0)
    expect(out.bassPower).toBe(0)
  })

  it('rises faster than it falls', () => {
    const features = new AudioFeatures()
    const loud = spectrumWith(20, 250, -30)
    const silent = new Float32Array(BINS).fill(-100)
    settle(features, silent)
    const up = features.update(loud, SAMPLE_RATE, 2000).bassPower
    settle(features, loud)
    const down = 1 - features.update(silent, SAMPLE_RATE, 5000).bassPower
    expect(up).toBeGreaterThan(down)
  })

  it('keeps levels between 0 and 1 for any input', () => {
    const out = settle(new AudioFeatures(), new Float32Array(BINS).fill(0))
    for (const v of [out.bassPower, out.midPower, out.treblePower]) {
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(1)
    }
  })
})

describe('brightness (spectral centroid)', () => {
  it('is low for a bass tone and high for a treble tone', () => {
    const low = settle(new AudioFeatures(), spectrumWith(80, 120, -30)).spectralCentroid
    const high = settle(new AudioFeatures(), spectrumWith(6000, 9000, -30)).spectralCentroid
    expect(low).toBeLessThan(0.3)
    expect(high).toBeGreaterThan(0.7)
  })

  it('holds its value through silence', () => {
    const features = new AudioFeatures()
    const bright = settle(features, spectrumWith(6000, 9000, -30)).spectralCentroid
    const silent = new Float32Array(BINS).fill(-100)
    let out = features.update(silent, SAMPLE_RATE, 2000)
    for (let t = 1; t < 60; t++) out = features.update(silent, SAMPLE_RATE, 2000 + (t * 1000) / 60)
    expect(out.spectralCentroid).toBeCloseTo(bright, 3)
  })
})

describe('display bands', () => {
  it('gives the bass (under 250 Hz) about a fifth of 128 bars', () => {
    const edges = kneeLogEdges(128, 30, 16000, SAMPLE_RATE, BINS)
    const binWidth = SAMPLE_RATE / (BINS * 2)
    let bassBars = 0
    for (let b = 0; b < 128; b++) if (edges[b + 1] * binWidth <= 250) bassBars++
    expect(bassBars).toBeGreaterThan(18)
    expect(bassBars).toBeLessThan(35)
  })
})
