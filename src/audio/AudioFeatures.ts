/**
 * AudioFeatures.ts
 *
 * Turns one unsmoothed dB spectrum per frame into the values the visuals read from the store:
 * band levels, beat, confidence, tempo, spectral flux and brightness (spectral centroid).
 *
 * Bands are defined in Hz. The old code used fixed bin numbers on a 128-bin spectrum, so
 * "bass" was 0 to about 1.7 kHz (vocals and snares included) and "treble" sat above the
 * cutoff of most streamed previews.
 */

import { BeatDetector } from './BeatDetector'
import { bandBins, bandLevel, dbToMagnitude, hzToBin, MIN_DB, type BinRange } from './spectrum'

export const BANDS_HZ = {
  bass: [20, 250],
  mid: [250, 4000],
  treble: [4000, 16000],
} as const

/**
 * Levels rise fast and fall slowly, like a VU meter. The analyser has no smoothing (so
 * onsets stay sharp), so this is where the visuals get their smoothness back.
 */
const ATTACK_MS = 15
const RELEASE_MS = 140

/**
 * Brightness is where the energy sits between these two frequencies on a log scale: 0 when
 * it is all low end, 1 when it is all air. It moves slowly so colour shifts feel deliberate.
 */
const CENTROID_LOW_HZ = 60
const CENTROID_HIGH_HZ = 12000
const CENTROID_MS = 300
/** Below this (dB) a frame counts as silence and brightness holds where it was. */
const CENTROID_GATE_DB = MIN_DB + 15

export interface AudioFeatureFrame {
  beat: boolean
  beatConfidence: number
  bassPower: number
  midPower: number
  treblePower: number
  bpm: number
  spectralFlux: number
  spectralCentroid: number
}

export class AudioFeatures {
  private readonly beats = new BeatDetector()
  private layoutKey = ''
  private ranges: Record<keyof typeof BANDS_HZ, BinRange> = {
    bass: { from: 0, to: 0 },
    mid: { from: 0, to: 0 },
    treble: { from: 0, to: 0 },
  }
  private levels = { bass: 0, mid: 0, treble: 0 }
  private centroidRange: BinRange = { from: 0, to: 0 }
  private centroid = 0.4
  private lastTime: number | null = null

  update(spectrumDb: Float32Array, sampleRate: number, nowMs: number): AudioFeatureFrame {
    const key = `${spectrumDb.length}:${sampleRate}`
    if (key !== this.layoutKey) {
      this.layoutKey = key
      for (const band of Object.keys(BANDS_HZ) as (keyof typeof BANDS_HZ)[]) {
        const [low, high] = BANDS_HZ[band]
        this.ranges[band] = bandBins(low, high, sampleRate, spectrumDb.length)
      }
      this.centroidRange = {
        from: Math.max(1, hzToBin(CENTROID_LOW_HZ, sampleRate, spectrumDb.length)),
        to: Math.min(
          spectrumDb.length - 1,
          hzToBin(CENTROID_HIGH_HZ, sampleRate, spectrumDb.length)
        ),
      }
    }

    const dt =
      this.lastTime === null ? 1000 / 60 : Math.min(100, Math.max(0, nowMs - this.lastTime))
    this.lastTime = nowMs
    const attack = 1 - Math.exp(-dt / ATTACK_MS)
    const release = 1 - Math.exp(-dt / RELEASE_MS)

    for (const band of Object.keys(this.levels) as (keyof typeof BANDS_HZ)[]) {
      const target = bandLevel(spectrumDb, this.ranges[band])
      const current = this.levels[band]
      const rate = target > current ? attack : release
      this.levels[band] = current + (target - current) * rate
    }

    const target = this.measureCentroid(spectrumDb, sampleRate)
    if (target !== null) {
      this.centroid += (target - this.centroid) * (1 - Math.exp(-dt / CENTROID_MS))
    }

    const { beat, confidence, bpm, spectralFlux } = this.beats.detect(spectrumDb, sampleRate, nowMs)

    return {
      beat,
      beatConfidence: confidence,
      bassPower: this.levels.bass,
      midPower: this.levels.mid,
      treblePower: this.levels.treble,
      bpm,
      spectralFlux,
      spectralCentroid: this.centroid,
    }
  }

  /** Magnitude-weighted mean of log frequency, mapped to 0..1, or null on silence. */
  private measureCentroid(spectrumDb: Float32Array, sampleRate: number): number | null {
    const binHz = sampleRate / (spectrumDb.length * 2)
    const lowLog = Math.log2(CENTROID_LOW_HZ)
    const span = Math.log2(CENTROID_HIGH_HZ) - lowLog
    let weighted = 0
    let total = 0
    let loudest = MIN_DB
    for (let i = this.centroidRange.from; i <= this.centroidRange.to; i++) {
      const db = spectrumDb[i]
      if (db > loudest) loudest = db
      const m = dbToMagnitude(db)
      weighted += m * (Math.log2(i * binHz) - lowLog)
      total += m
    }
    if (total <= 0 || loudest < CENTROID_GATE_DB) return null
    return Math.min(1, Math.max(0, weighted / total / span))
  }

  setTempoHint(bpm: number) {
    this.beats.setTempoHint(bpm)
  }

  reset() {
    this.beats.reset()
    this.levels = { bass: 0, mid: 0, treble: 0 }
    this.centroid = 0.4
    this.lastTime = null
  }
}
