/**
 * AudioFeatures.ts
 *
 * Turns one unsmoothed dB spectrum per frame into the values the visuals read from the store:
 * band levels, beat, confidence, tempo and spectral flux.
 *
 * Bands are defined in Hz. The old code used fixed bin numbers on a 128-bin spectrum, so
 * "bass" was 0 to about 1.7 kHz (vocals and snares included) and "treble" sat above the
 * cutoff of most streamed previews.
 */

import { BeatDetector } from './BeatDetector'
import { bandBins, bandLevel, type BinRange } from './spectrum'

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

export interface AudioFeatureFrame {
  beat: boolean
  beatConfidence: number
  bassPower: number
  midPower: number
  treblePower: number
  bpm: number
  spectralFlux: number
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
  private lastTime: number | null = null

  update(spectrumDb: Float32Array, sampleRate: number, nowMs: number): AudioFeatureFrame {
    const key = `${spectrumDb.length}:${sampleRate}`
    if (key !== this.layoutKey) {
      this.layoutKey = key
      for (const band of Object.keys(BANDS_HZ) as (keyof typeof BANDS_HZ)[]) {
        const [low, high] = BANDS_HZ[band]
        this.ranges[band] = bandBins(low, high, sampleRate, spectrumDb.length)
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

    const { beat, confidence, bpm, spectralFlux } = this.beats.detect(spectrumDb, sampleRate, nowMs)

    return {
      beat,
      beatConfidence: confidence,
      bassPower: this.levels.bass,
      midPower: this.levels.mid,
      treblePower: this.levels.treble,
      bpm,
      spectralFlux,
    }
  }

  setTempoHint(bpm: number) {
    this.beats.setTempoHint(bpm)
  }

  reset() {
    this.beats.reset()
    this.levels = { bass: 0, mid: 0, treble: 0 }
    this.lastTime = null
  }
}
