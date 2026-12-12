/**
 * AudioEngine.ts
 *
 * Singleton class that owns the Web Audio API context and analyser.
 * Must never be instantiated more than once — the AudioContext is a
 * limited browser resource and creating multiples causes glitches.
 *
 * IMPORTANT: AudioContext must be created inside a user gesture handler
 * (click, keydown, etc.) due to browser autoplay policy. Call init()
 * only after the user has interacted with the page.
 *
 * Two analysers hang off the same source:
 * - `analyser` (fftSize 256, smoothing 0.8): waveform data, and the node Butterchurn reads.
 * - `spectrumAnalyser` (fftSize 2048, no smoothing, float dB): about 21 Hz per bin, enough to
 *   tell a kick from a vocal. Band levels and beat detection read it raw, and
 *   getFrequencyData() builds the 128 display bars from it on a log-like scale.
 */

import {
  MAX_DB,
  MIN_DB,
  bandMagnitude,
  dbToMagnitude,
  kneeLogEdges,
  magnitudeToDb,
  normaliseDb,
} from './spectrum'

const SPECTRUM_FFT_SIZE = 2048
/** Display bars: same count as before, so every drawn visual keeps working unchanged. */
const DISPLAY_BARS = 128
const DISPLAY_LOW_HZ = 30
const DISPLAY_HIGH_HZ = 16000
/** Per 60 fps frame, matching the old analyser's smoothingTimeConstant. */
const DISPLAY_SMOOTHING = 0.8
/** Calls closer together than this are treated as the same frame and share one read. */
const SAME_FRAME_MS = 3

export class AudioEngine {
  private static instance: AudioEngine
  private context: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private source: MediaElementAudioSourceNode | null = null
  private spectrumAnalyser: AnalyserNode | null = null
  private element: HTMLAudioElement | null = null
  private _isInitialised = false

  // Reusable buffers to avoid allocations in the hot path
  private waveBuffer: Uint8Array | null = null

  // Spectrum and display state
  private spectrumDb: Float32Array | null = null
  private spectrumReadAt = -Infinity
  private magnitudes: Float32Array | null = null
  private displayEdges: Float32Array | null = null
  private displaySmoothed = new Float32Array(DISPLAY_BARS)
  private displayBytes = new Uint8Array(DISPLAY_BARS)
  private displayBuiltAt = -Infinity

  // Pre-allocated empty buffers for idle state
  private emptyFreq = new Uint8Array(DISPLAY_BARS)
  private emptyWave = new Uint8Array(256).fill(128)
  private emptySpectrum = new Float32Array(SPECTRUM_FFT_SIZE / 2).fill(MIN_DB)

  private constructor() {}

  static getInstance(): AudioEngine {
    if (!AudioEngine.instance) {
      AudioEngine.instance = new AudioEngine()
    }
    return AudioEngine.instance
  }

  /**
   * Wire up an <audio> element to the analyser.
   * Call this exactly once, inside a user gesture handler.
   * Calling it a second time on the same element is a no-op.
   */
  init(audioElement: HTMLAudioElement): void {
    if (this._isInitialised) return

    this.context = new AudioContext()
    this.analyser = this.context.createAnalyser()

    // Waveform data and Butterchurn's input. Kept as it was.
    this.analyser.fftSize = 256
    this.analyser.smoothingTimeConstant = 0.8

    // Analysis: high resolution and unsmoothed, because smoothing hides onsets
    this.spectrumAnalyser = this.context.createAnalyser()
    this.spectrumAnalyser.fftSize = SPECTRUM_FFT_SIZE
    this.spectrumAnalyser.smoothingTimeConstant = 0
    this.spectrumAnalyser.minDecibels = MIN_DB
    this.spectrumAnalyser.maxDecibels = MAX_DB

    this.element = audioElement
    this.source = this.context.createMediaElementSource(audioElement)
    this.source.connect(this.analyser)
    this.source.connect(this.spectrumAnalyser)
    this.analyser.connect(this.context.destination)

    this._isInitialised = true
  }

  /**
   * Must be called inside a user gesture to satisfy browser autoplay policy.
   * Safe to call even if context is already running.
   */
  resume(): Promise<void> {
    if (!this.context) return Promise.resolve()
    return this.context.resume()
  }

  /**
   * Unsmoothed spectrum in dB, 1024 bins of about 21 Hz. Use for analysis, not drawing.
   * Several callers in one frame share a single read.
   * NOTE: Returns a shared reference to an internal buffer. Do not modify or store.
   */
  getSpectrumDb(): Float32Array {
    if (!this.spectrumAnalyser) return this.emptySpectrum
    const now = performance.now()
    if (this.spectrumDb && now - this.spectrumReadAt < SAME_FRAME_MS) return this.spectrumDb
    if (!this.spectrumDb)
      this.spectrumDb = new Float32Array(this.spectrumAnalyser.frequencyBinCount)
    // @ts-expect-error - Web Audio API expects Float32Array<ArrayBuffer>
    this.spectrumAnalyser.getFloatFrequencyData(this.spectrumDb)
    this.spectrumReadAt = now
    return this.spectrumDb
  }

  /**
   * Display spectrum: 128 values (0–255), 30 Hz to 16 kHz on a log-like scale, smoothed like
   * the old analyser. Bars used to be linear in frequency, so the bass got one or two of them
   * and the top third was nearly empty on streamed previews.
   * Several callers in one frame share one result, so smoothing runs once per frame.
   * NOTE: Returns a shared reference to an internal buffer. Do not modify or store.
   */
  getFrequencyData(): Uint8Array {
    if (!this.spectrumAnalyser || !this.context) return this.emptyFreq
    const now = performance.now()
    if (now - this.displayBuiltAt < SAME_FRAME_MS) return this.displayBytes

    const spectrum = this.getSpectrumDb()
    const binCount = spectrum.length
    if (!this.magnitudes || this.magnitudes.length !== binCount) {
      this.magnitudes = new Float32Array(binCount)
      this.displayEdges = kneeLogEdges(
        DISPLAY_BARS,
        DISPLAY_LOW_HZ,
        DISPLAY_HIGH_HZ,
        this.context.sampleRate,
        binCount
      )
    }
    for (let i = 0; i < binCount; i++) this.magnitudes[i] = dbToMagnitude(spectrum[i])

    // Frame-rate independent version of "keep 80% of the old value each 60 fps frame".
    // Smoothing is done on linear magnitude, as the AnalyserNode does.
    const dt = Math.min(100, now - this.displayBuiltAt)
    const keep = Number.isFinite(dt) ? Math.pow(DISPLAY_SMOOTHING, dt / (1000 / 60)) : 0
    const edges = this.displayEdges!
    for (let b = 0; b < DISPLAY_BARS; b++) {
      const m = bandMagnitude(this.magnitudes, edges[b], edges[b + 1])
      const smoothed = keep * this.displaySmoothed[b] + (1 - keep) * m
      this.displaySmoothed[b] = smoothed
      this.displayBytes[b] = Math.round(normaliseDb(magnitudeToDb(smoothed)) * 255)
    }
    this.displayBuiltAt = now
    return this.displayBytes
  }

  /**
   * Returns time-domain (waveform) data (0–255 per sample, 128 = silence).
   * Use for the scrolling waveform line visualiser.
   * NOTE: Returns a shared reference to an internal buffer. Do not modify or store.
   */
  getWaveformData(): Uint8Array {
    if (!this.analyser) {
      return this.emptyWave
    }
    if (!this.waveBuffer) {
      this.waveBuffer = new Uint8Array(this.analyser.fftSize)
    }
    // @ts-expect-error - Web Audio API expects Uint8Array<ArrayBuffer>
    this.analyser.getByteTimeDomainData(this.waveBuffer)
    return this.waveBuffer
  }

  /**
   * Where playback is and how long the loaded audio really is, read straight from the element
   * so a visual can follow it every frame. A Deezer preview's duration is its 30 seconds, not
   * the full song's. Null until the engine is initialised or while no audio is loaded.
   */
  getPlayback(): { time: number; duration: number; playing: boolean } | null {
    const el = this.element
    if (!el || !Number.isFinite(el.duration) || el.duration <= 0) return null
    return { time: el.currentTime, duration: el.duration, playing: !el.paused && !el.ended }
  }

  get isInitialised(): boolean {
    return this._isInitialised
  }

  get sampleRate(): number {
    return this.context?.sampleRate ?? 44100
  }

  get audioContext(): AudioContext | null {
    return this.context
  }

  get analyserNode(): AnalyserNode | null {
    return this.analyser
  }
}

// Export the singleton instance directly — import this everywhere,
// never call new AudioEngine().
export const audioEngine = AudioEngine.getInstance()
