/**
 * spectrum.ts
 *
 * Frequency helpers shared by the analysis and display code. Everything here works in Hz,
 * not bin numbers, so it stays correct whatever fftSize or sample rate is in use.
 */

/** Matches the AnalyserNode defaults, which getByteFrequencyData scales against. */
export const MIN_DB = -100
export const MAX_DB = -30

/** Index of the FFT bin that holds `hz`, clamped to the spectrum. */
export function hzToBin(hz: number, sampleRate: number, binCount: number): number {
  const binWidth = sampleRate / (binCount * 2)
  return Math.min(binCount - 1, Math.max(0, Math.round(hz / binWidth)))
}

/** dB value mapped to 0–1 the way getByteFrequencyData maps it to 0–255. */
export function normaliseDb(db: number): number {
  if (!(db > MIN_DB)) return 0 // also catches -Infinity and NaN
  if (db >= MAX_DB) return 1
  return (db - MIN_DB) / (MAX_DB - MIN_DB)
}

/** Inclusive bin range for a band in Hz. Always at least one bin wide. */
export interface BinRange {
  from: number
  to: number
}

export function bandBins(
  lowHz: number,
  highHz: number,
  sampleRate: number,
  binCount: number
): BinRange {
  const from = hzToBin(lowHz, sampleRate, binCount)
  const to = Math.max(from, hzToBin(highHz, sampleRate, binCount))
  return { from, to }
}

/** Mean of the normalised dB values over a bin range (0–1). */
export function bandLevel(spectrumDb: Float32Array, range: BinRange): number {
  let total = 0
  for (let i = range.from; i <= range.to; i++) total += normaliseDb(spectrumDb[i])
  return total / (range.to - range.from + 1)
}

/**
 * Splits lowHz–highHz into `count` bands on a log scale with a knee: log(1 + f / knee).
 * A pure log scale gives a third of the bars to the bass, a linear one gives it one or two.
 * A knee of about 100 Hz lands in between, so the bass gets roughly a fifth of the bars.
 *
 * Returns fractional bin positions for each band edge (count + 1 values).
 */
export function kneeLogEdges(
  count: number,
  lowHz: number,
  highHz: number,
  sampleRate: number,
  binCount: number,
  kneeHz = 100
): Float32Array {
  const binWidth = sampleRate / (binCount * 2)
  const scale = (hz: number) => Math.log(1 + hz / kneeHz)
  const unscale = (s: number) => (Math.exp(s) - 1) * kneeHz
  const s0 = scale(lowHz)
  const s1 = scale(Math.min(highHz, (sampleRate / 2) * 0.98))
  const edges = new Float32Array(count + 1)
  for (let i = 0; i <= count; i++) {
    const hz = unscale(s0 + ((s1 - s0) * i) / count)
    edges[i] = Math.min(binCount - 1, hz / binWidth)
  }
  return edges
}

/**
 * Linear magnitude of one display band. Bands narrower than a bin interpolate between the two
 * nearest bins (so low bars don't step in blocks); wider bands take the loudest bin in range.
 */
export function bandMagnitude(magnitudes: Float32Array, startBin: number, endBin: number): number {
  if (endBin - startBin < 1) {
    const centre = (startBin + endBin) / 2
    const i = Math.floor(centre)
    const t = centre - i
    const a = magnitudes[i]
    const b = magnitudes[Math.min(magnitudes.length - 1, i + 1)]
    return a + (b - a) * t
  }
  let max = 0
  const last = Math.min(magnitudes.length - 1, Math.ceil(endBin))
  for (let i = Math.floor(startBin); i <= last; i++) if (magnitudes[i] > max) max = magnitudes[i]
  return max
}

/** dB to linear amplitude and back. */
export const dbToMagnitude = (db: number) => (Number.isFinite(db) ? Math.pow(10, db / 20) : 0)
export const magnitudeToDb = (m: number) => (m > 0 ? 20 * Math.log10(m) : -Infinity)
