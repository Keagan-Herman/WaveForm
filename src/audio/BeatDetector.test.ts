import { describe, it, expect, beforeEach } from 'vitest'
import { BeatDetector, foldBpm } from './BeatDetector'
import { hzToBin } from './spectrum'

const SAMPLE_RATE = 44100
const BINS = 1024
const FRAME_MS = 1000 / 60

function quietSpectrum(db = -90) {
  return new Float32Array(BINS).fill(db)
}

/** A spectrum with energy between lowHz and highHz. */
function withBand(base: Float32Array, lowHz: number, highHz: number, db: number) {
  const out = new Float32Array(base)
  const from = hzToBin(lowHz, SAMPLE_RATE, BINS)
  const to = hzToBin(highHz, SAMPLE_RATE, BINS)
  for (let i = from; i <= to; i++) out[i] = db
  return out
}

describe('BeatDetector', () => {
  let detector: BeatDetector
  let time: number

  const frame = (spectrum: Float32Array, ms = FRAME_MS) => {
    time += ms
    return detector.detect(spectrum, SAMPLE_RATE, time)
  }

  beforeEach(() => {
    detector = new BeatDetector()
    time = 0
  })

  it('reports no beat on silence', () => {
    const silence = quietSpectrum()
    for (let i = 0; i < 120; i++) expect(frame(silence).beat).toBe(false)
  })

  it('detects a kick after quiet history', () => {
    const quiet = quietSpectrum()
    for (let i = 0; i < 60; i++) frame(quiet)
    const result = frame(withBand(quiet, 40, 180, -35))
    expect(result.beat).toBe(true)
    expect(result.confidence).toBeGreaterThan(0)
  })

  it('does not fire on a steady loud bass note', () => {
    const held = withBand(quietSpectrum(), 40, 180, -35)
    for (let i = 0; i < 60; i++) frame(quietSpectrum())
    frame(held) // the attack can be a beat
    let later = 0
    for (let i = 0; i < 60; i++) if (frame(held).beat) later++
    expect(later).toBe(0)
  })

  it('ignores a vocal-range rise for kick purposes when it is small', () => {
    const quiet = quietSpectrum(-60)
    for (let i = 0; i < 60; i++) frame(quiet)
    // A gentle 4 dB swell around 1 kHz should not count as a beat
    expect(frame(withBand(quiet, 800, 1200, -56)).beat).toBe(false)
  })

  it('applies a refractory period so one kick fires once', () => {
    const quiet = quietSpectrum()
    for (let i = 0; i < 60; i++) frame(quiet)
    expect(frame(withBand(quiet, 40, 180, -50)).beat).toBe(true)
    // An even bigger rise 30 ms later is inside the refractory window
    expect(frame(withBand(quiet, 40, 180, -30), 30).beat).toBe(false)
  })

  it('behaves the same at 60 and 120 fps', () => {
    const run = (frameMs: number) => {
      detector = new BeatDetector()
      time = 0
      const quiet = quietSpectrum()
      const kick = withBand(quiet, 40, 180, -35)
      let beats = 0
      // Two seconds at 120 BPM: a kick every 500 ms, one frame long
      for (let t = 0; t < 4000; t += frameMs) {
        const isKick = t >= 1000 && Math.floor(t / 500) !== Math.floor((t - frameMs) / 500)
        if (frame(isKick ? kick : quiet, frameMs).beat) beats++
      }
      return beats
    }
    expect(run(1000 / 60)).toBe(run(1000 / 120))
  })

  it('estimates 120 BPM from kicks 500 ms apart', () => {
    const quiet = quietSpectrum()
    const kick = withBand(quiet, 40, 180, -35)
    let bpm = 0
    for (let t = 0; t < 8000; t += FRAME_MS) {
      const isKick = t >= 1000 && Math.floor(t / 500) !== Math.floor((t - FRAME_MS) / 500)
      bpm = frame(isKick ? kick : quiet).bpm
    }
    expect(bpm).toBeGreaterThan(115)
    expect(bpm).toBeLessThan(125)
  })

  it('folds a 60 BPM pulse up into range', () => {
    expect(foldBpm(60)).toBe(120)
    expect(foldBpm(240)).toBe(120)
    expect(foldBpm(0)).toBe(0)
  })

  it('uses a tempo hint until onsets say otherwise', () => {
    detector.setTempoHint(128)
    expect(frame(quietSpectrum()).bpm).toBe(128)
  })

  it('reports spectralFlux between 0 and 1, higher on a full-band burst', () => {
    const quiet = quietSpectrum()
    const first = frame(quiet)
    expect(first.spectralFlux).toBe(0)
    const burst = frame(quietSpectrum(-35))
    expect(burst.spectralFlux).toBeGreaterThan(0.5)
    expect(burst.spectralFlux).toBeLessThanOrEqual(1)
  })

  it('resets state', () => {
    const quiet = quietSpectrum()
    for (let i = 0; i < 60; i++) frame(quiet)
    frame(withBand(quiet, 40, 180, -35))
    detector.reset()
    const result = frame(quiet)
    expect(result.beat).toBe(false)
    expect(result.bpm).toBe(0)
  })
})
