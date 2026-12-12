/**
 * BeatDetector.ts
 *
 * Onset (beat) detection and tempo estimation on a high-resolution dB spectrum.
 *
 * - Onsets: spectral flux in the style of SuperFlux (Böck and Widmer, 2013). Each frame's
 *   rise is measured against a max filter of the previous frame across neighbouring bands,
 *   which stops vibrato and slides from counting as new notes.
 * - Kicks drive `beat`: flux in 40–180 Hz against an adaptive threshold (mean + k·std over
 *   the last 1.5 s). A strong full-band onset (snare-led music) also counts.
 * - A refractory period stops one kick firing twice.
 * - Every window is measured in milliseconds, so behaviour is the same at 60 and 120 fps.
 * - Tempo: a histogram of gaps between recent onsets, folded into 70–180 BPM.
 *
 * Input must be unsmoothed (smoothingTimeConstant 0). Smoothing hides onsets.
 */

import { bandBins, kneeLogEdges, normaliseDb, type BinRange } from './spectrum'

export interface BeatResult {
  beat: boolean
  /** 0–1: how far past the threshold this onset was. 0 when there is no beat. */
  confidence: number
  /** Estimated tempo, or 0 until there are enough onsets. */
  bpm: number
  /** 0–1: full-band onset strength this frame. */
  spectralFlux: number
}

interface Options {
  /** Threshold = mean + sensitivity · std of recent flux. */
  sensitivity?: number
  thresholdWindowMs?: number
  refractoryMs?: number
}

const KICK_LOW_HZ = 40
const KICK_HIGH_HZ = 180
const FLUX_BANDS = 48
const FLUX_LOW_HZ = 30
const FLUX_HIGH_HZ = 16000
/** Mean rise per band below which nothing counts as an onset (about 3 dB). */
const KICK_FLOOR = 0.045
const FULL_FLOOR = 0.03
/** A full-band onset also counts as a beat above this confidence. */
const FULL_BAND_CONFIDENCE = 0.5
/** spectralFlux reaches 1 at this mean rise per band (about 10 dB). */
const FLUX_FULL_SCALE = 0.15
const MIN_HISTORY_FRAMES = 8

const BPM_MIN = 70
const BPM_MAX = 180
const ONSET_MEMORY_MS = 8000
const MIN_ONSETS_FOR_BPM = 4
const BPM_SMOOTHING = 0.25

/** Ring buffer of timestamped values with mean and std over a recent time window. */
class TimedWindow {
  private values: Float64Array
  private times: Float64Array
  private head = 0
  private count = 0

  constructor(capacity: number) {
    this.values = new Float64Array(capacity)
    this.times = new Float64Array(capacity)
  }

  push(value: number, time: number) {
    this.values[this.head] = value
    this.times[this.head] = time
    this.head = (this.head + 1) % this.values.length
    if (this.count < this.values.length) this.count++
  }

  /** Mean and standard deviation of entries newer than `since`. */
  stats(since: number): { mean: number; std: number; n: number } {
    let sum = 0
    let sumSq = 0
    let n = 0
    const cap = this.values.length
    for (let k = 1; k <= this.count; k++) {
      const i = (this.head - k + cap) % cap
      if (this.times[i] < since) break
      sum += this.values[i]
      sumSq += this.values[i] * this.values[i]
      n++
    }
    if (n === 0) return { mean: 0, std: 0, n }
    const mean = sum / n
    return { mean, std: Math.sqrt(Math.max(0, sumSq / n - mean * mean)), n }
  }

  clear() {
    this.head = 0
    this.count = 0
  }
}

export class BeatDetector {
  private readonly sensitivity: number
  private readonly thresholdWindowMs: number
  private readonly refractoryMs: number

  // Layout, rebuilt when the sample rate or FFT size changes
  private layoutKey = ''
  private kickBins: BinRange = { from: 0, to: 0 }
  private bandStarts = new Int32Array(FLUX_BANDS)
  private bandEnds = new Int32Array(FLUX_BANDS)

  private prevKick: Float32Array | null = null
  private kickNow: Float32Array | null = null
  private prevBands = new Float32Array(FLUX_BANDS)
  private bandsNow = new Float32Array(FLUX_BANDS)
  private hasPrev = false

  private kickWindow = new TimedWindow(512)
  private fullWindow = new TimedWindow(512)
  private lastBeatTime = -Infinity

  private onsetTimes: number[] = []
  private histogram = new Float32Array(BPM_MAX - BPM_MIN + 1)
  private bpm = 0

  constructor({ sensitivity = 1.5, thresholdWindowMs = 1500, refractoryMs = 120 }: Options = {}) {
    this.sensitivity = sensitivity
    this.thresholdWindowMs = thresholdWindowMs
    this.refractoryMs = refractoryMs
  }

  /**
   * Call once per frame.
   * @param spectrumDb dB per bin, from getFloatFrequencyData with no smoothing
   * @param sampleRate the AudioContext sample rate
   * @param nowMs a monotonic timestamp in milliseconds (the rAF timestamp is ideal)
   */
  detect(spectrumDb: Float32Array, sampleRate: number, nowMs: number): BeatResult {
    this.ensureLayout(spectrumDb.length, sampleRate)
    const kickNow = this.kickNow!
    const prevKick = this.prevKick!

    // Current frame, normalised to 0–1
    for (let i = 0; i < kickNow.length; i++) {
      kickNow[i] = normaliseDb(spectrumDb[this.kickBins.from + i])
    }
    for (let b = 0; b < FLUX_BANDS; b++) {
      let max = 0
      for (let i = this.bandStarts[b]; i <= this.bandEnds[b]; i++) {
        const v = normaliseDb(spectrumDb[i])
        if (v > max) max = v
      }
      this.bandsNow[b] = max
    }

    const kickFlux = this.hasPrev ? superFlux(kickNow, prevKick) : 0
    const fullFlux = this.hasPrev ? superFlux(this.bandsNow, this.prevBands) : 0
    prevKick.set(kickNow)
    this.prevBands.set(this.bandsNow)
    this.hasPrev = true

    // Thresholds from the recent past, before adding this frame
    const since = nowMs - this.thresholdWindowMs
    const kickStats = this.kickWindow.stats(since)
    const fullStats = this.fullWindow.stats(since)
    this.kickWindow.push(kickFlux, nowMs)
    this.fullWindow.push(fullFlux, nowMs)

    const spectralFlux = Math.min(1, fullFlux / FLUX_FULL_SCALE)
    // Need a few frames of history before judging anything
    if (kickStats.n < MIN_HISTORY_FRAMES) {
      return { beat: false, confidence: 0, bpm: this.bpm, spectralFlux }
    }

    const kickThresh = Math.max(KICK_FLOOR, kickStats.mean + this.sensitivity * kickStats.std)
    const fullThresh = Math.max(FULL_FLOOR, fullStats.mean + this.sensitivity * fullStats.std)
    const kickConfidence =
      kickFlux > kickThresh ? Math.min(1, (kickFlux - kickThresh) / kickThresh) : 0
    const fullConfidence =
      fullFlux > fullThresh ? Math.min(1, (fullFlux - fullThresh) / fullThresh) : 0

    const isOnset = kickFlux > kickThresh || fullConfidence > FULL_BAND_CONFIDENCE
    const beat = isOnset && nowMs - this.lastBeatTime >= this.refractoryMs

    if (beat) {
      this.lastBeatTime = nowMs
      this.recordOnset(nowMs)
    }

    return {
      beat,
      confidence: beat ? Math.max(kickConfidence, fullConfidence) : 0,
      bpm: this.bpm,
      spectralFlux,
    }
  }

  /** Seed or override the tempo, for example from track metadata. */
  setTempoHint(bpm: number) {
    if (bpm > 0) this.bpm = foldBpm(bpm)
  }

  reset(): void {
    this.hasPrev = false
    this.kickWindow.clear()
    this.fullWindow.clear()
    this.lastBeatTime = -Infinity
    this.onsetTimes = []
    this.bpm = 0
  }

  private ensureLayout(binCount: number, sampleRate: number) {
    const key = `${binCount}:${sampleRate}`
    if (key === this.layoutKey) return
    this.layoutKey = key

    this.kickBins = bandBins(KICK_LOW_HZ, KICK_HIGH_HZ, sampleRate, binCount)
    const kickLen = this.kickBins.to - this.kickBins.from + 1
    this.kickNow = new Float32Array(kickLen)
    this.prevKick = new Float32Array(kickLen)

    // Log bands for full-band flux (knee near 0 gives an almost pure log scale)
    const edges = kneeLogEdges(FLUX_BANDS, FLUX_LOW_HZ, FLUX_HIGH_HZ, sampleRate, binCount, 1)
    for (let b = 0; b < FLUX_BANDS; b++) {
      const start = Math.round(edges[b])
      this.bandStarts[b] = start
      this.bandEnds[b] = Math.max(start, Math.round(edges[b + 1]) - 1)
    }
    this.hasPrev = false
  }

  private recordOnset(nowMs: number) {
    const times = this.onsetTimes
    times.push(nowMs)
    while (times.length > 0 && times[0] < nowMs - ONSET_MEMORY_MS) times.shift()
    if (times.length < MIN_ONSETS_FOR_BPM) return

    // Gaps from each onset to the next three, folded into range. Skipping one or two
    // onsets lets the true beat show through when off-beats or fills are detected too.
    const hist = this.histogram
    hist.fill(0)
    for (let i = 0; i < times.length; i++) {
      for (let k = 1; k <= 3 && i + k < times.length; k++) {
        const gap = times[i + k] - times[i]
        if (gap <= 0) continue
        const bpm = foldBpm(60000 / gap)
        const idx = Math.round(bpm) - BPM_MIN
        const weight = 1 / k
        hist[idx] += weight
        if (idx > 0) hist[idx - 1] += weight * 0.5
        if (idx < hist.length - 1) hist[idx + 1] += weight * 0.5
      }
    }

    let best = 0
    for (let i = 1; i < hist.length; i++) if (hist[i] > hist[best]) best = i
    if (hist[best] === 0) return
    const estimate = best + BPM_MIN

    this.bpm = this.bpm === 0 ? estimate : this.bpm + (estimate - this.bpm) * BPM_SMOOTHING
  }
}

/** Mean positive rise of `now` over a 3-wide max filter of `prev`. */
function superFlux(now: Float32Array, prev: Float32Array): number {
  const n = now.length
  let total = 0
  for (let i = 0; i < n; i++) {
    let ref = prev[i]
    if (i > 0 && prev[i - 1] > ref) ref = prev[i - 1]
    if (i < n - 1 && prev[i + 1] > ref) ref = prev[i + 1]
    const rise = now[i] - ref
    if (rise > 0) total += rise
  }
  return total / n
}

/** Doubles or halves a tempo until it falls in BPM_MIN–BPM_MAX. */
export function foldBpm(bpm: number): number {
  if (!(bpm > 0)) return 0
  let b = bpm
  while (b < BPM_MIN) b *= 2
  while (b > BPM_MAX) b /= 2
  return Math.min(BPM_MAX, Math.max(BPM_MIN, b))
}
