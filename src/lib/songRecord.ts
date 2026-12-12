/**
 * songRecord.ts
 *
 * The build-up modes (Tree, and the ones that follow it) turn a whole song into one object that
 * grows as it plays. They need to know what each part of the song sounded like, in order, and
 * to stay the same if the listener skips back. This records the live audio features into a
 * fixed number of slots across the song's length, one running average per slot.
 *
 * A slot the listener skipped was never heard, so it reads as a quiet value made from the
 * track's own seed. The object still builds through that part, and the same track always
 * builds the same way through it.
 *
 * Small numbers only: a few floats, a beat count and a 24-band spectrum per slot, never raw
 * audio.
 */

/** Slots across a song. A 30 second preview gives about eight a second. */
export const SONG_SLOTS = 240
/** Frequency bands kept per slot, low to high, each 0 to 1 */
export const SPECTRUM_BANDS = 24

export interface SlotFeatures {
  bass: number
  mid: number
  treble: number
  flux: number
  /** 0 (all low end) to 1 (all treble) */
  centroid: number
  /** Beats heard in the slot */
  beats: number
  /** False when the slot was skipped and these values come from the track's seed */
  heard: boolean
}

export interface SongRecord {
  trackId: string | number
  seed: number
  frames: Uint16Array
  bass: Float32Array
  mid: Float32Array
  treble: Float32Array
  flux: Float32Array
  centroid: Float32Array
  beats: Uint16Array
  /** SONG_SLOTS rows of SPECTRUM_BANDS running averages */
  spectrum: Float32Array
  /** Frames that carried a spectrum, per slot */
  spectrumFrames: Uint16Array
}

export interface LiveFeatures {
  bass: number
  mid: number
  treble: number
  flux: number
  centroid: number
}

/** FNV-1a over the id's text, so the same track always gets the same seed. */
export function seedForTrack(trackId: string | number): number {
  const text = String(trackId)
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** Mulberry32: a small, fast seeded random number generator returning [0, 1). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function createSongRecord(trackId: string | number): SongRecord {
  return {
    trackId,
    seed: seedForTrack(trackId),
    frames: new Uint16Array(SONG_SLOTS),
    bass: new Float32Array(SONG_SLOTS),
    mid: new Float32Array(SONG_SLOTS),
    treble: new Float32Array(SONG_SLOTS),
    flux: new Float32Array(SONG_SLOTS),
    centroid: new Float32Array(SONG_SLOTS),
    beats: new Uint16Array(SONG_SLOTS),
    spectrum: new Float32Array(SONG_SLOTS * SPECTRUM_BANDS),
    spectrumFrames: new Uint16Array(SONG_SLOTS),
  }
}

/** 0 at the start of the song, 1 at the end. */
export function songProgress(time: number, duration: number): number {
  if (!(duration > 0) || !Number.isFinite(time)) return 0
  return Math.min(1, Math.max(0, time / duration))
}

/** The slot that a point in the song falls in. */
export function slotAt(progress: number): number {
  return Math.min(SONG_SLOTS - 1, Math.max(0, Math.floor(progress * SONG_SLOTS)))
}

/** Frames beyond this in one slot add nothing new, and the count must fit a Uint16. */
const MAX_FRAMES_PER_SLOT = 60000

/**
 * Add one frame of live features to the slot at this point in the song. A slot keeps a running
 * average, so it is the same at 30 or 144 frames a second. A new beat adds one to its count.
 * The spectrum, when given, holds SPECTRUM_BANDS values from 0 to 1.
 */
export function recordFrame(
  record: SongRecord,
  progress: number,
  live: LiveFeatures,
  newBeat: boolean,
  spectrum?: ArrayLike<number>
): void {
  const i = slotAt(progress)
  if (spectrum && spectrum.length >= SPECTRUM_BANDS) {
    const sn = record.spectrumFrames[i]
    if (sn < MAX_FRAMES_PER_SLOT) {
      const sw = 1 / (sn + 1)
      const row = i * SPECTRUM_BANDS
      for (let b = 0; b < SPECTRUM_BANDS; b++) {
        record.spectrum[row + b] += (spectrum[b] - record.spectrum[row + b]) * sw
      }
      record.spectrumFrames[i] = sn + 1
    }
  }
  const n = record.frames[i]
  if (n >= MAX_FRAMES_PER_SLOT) return
  const w = 1 / (n + 1)
  record.bass[i] += (live.bass - record.bass[i]) * w
  record.mid[i] += (live.mid - record.mid[i]) * w
  record.treble[i] += (live.treble - record.treble[i]) * w
  record.flux[i] += (live.flux - record.flux[i]) * w
  record.centroid[i] += (live.centroid - record.centroid[i]) * w
  record.frames[i] = n + 1
  if (newBeat && record.beats[i] < 65535) record.beats[i]++
}

/** What a slot sounded like, or a quiet stand-in from the track's seed if it was skipped. */
export function readSlot(record: SongRecord, index: number, out: SlotFeatures): SlotFeatures {
  const i = Math.min(SONG_SLOTS - 1, Math.max(0, index))
  if (record.frames[i] > 0) {
    out.bass = record.bass[i]
    out.mid = record.mid[i]
    out.treble = record.treble[i]
    out.flux = record.flux[i]
    out.centroid = record.centroid[i]
    out.beats = record.beats[i]
    out.heard = true
    return out
  }
  const rand = seededRandom(record.seed ^ Math.imul(i + 1, 0x9e3779b1))
  out.bass = 0.2 + rand() * 0.2
  out.mid = 0.2 + rand() * 0.2
  out.treble = 0.1 + rand() * 0.2
  out.flux = rand() * 0.1
  out.centroid = 0.3 + rand() * 0.3
  out.beats = rand() < 0.35 ? 1 : 0
  out.heard = false
  return out
}

/**
 * A slot's spectrum, low band first. A slot heard without a spectrum, or skipped, gets a shape
 * made from its bass, mid and treble (and, when skipped, the track's seed).
 */
export function readSlotSpectrum(
  record: SongRecord,
  index: number,
  out: Float32Array
): Float32Array {
  const i = Math.min(SONG_SLOTS - 1, Math.max(0, index))
  if (record.spectrumFrames[i] > 0) {
    out.set(record.spectrum.subarray(i * SPECTRUM_BANDS, (i + 1) * SPECTRUM_BANDS))
    return out
  }
  const f = readSlot(record, i, scratchSlot)
  const rand = seededRandom(record.seed ^ Math.imul(i + 7, 0x85ebca6b))
  for (let b = 0; b < SPECTRUM_BANDS; b++) {
    const t = b / (SPECTRUM_BANDS - 1)
    // Bass, mid and treble as three soft humps across the bands
    const level =
      f.bass * Math.exp(-((t - 0.1) ** 2) / 0.02) +
      f.mid * Math.exp(-((t - 0.45) ** 2) / 0.04) +
      f.treble * Math.exp(-((t - 0.85) ** 2) / 0.03)
    out[b] = Math.min(1, level * (0.85 + rand() * 0.3))
  }
  return out
}

export function emptySlot(): SlotFeatures {
  return { bass: 0, mid: 0, treble: 0, flux: 0, centroid: 0, beats: 0, heard: false }
}

const scratchSlot: SlotFeatures = {
  bass: 0,
  mid: 0,
  treble: 0,
  flux: 0,
  centroid: 0,
  beats: 0,
  heard: false,
}

/**
 * Recordings kept for this session, so switching between build-up modes, or away and back,
 * keeps what was heard. Only the most recent few tracks are kept; each is about 30 KB.
 */
const KEEP = 8
const records = new Map<string, SongRecord>()

export function songRecordFor(trackId: string | number): SongRecord {
  const key = String(trackId)
  const existing = records.get(key)
  if (existing) {
    // Move to the back so the oldest is dropped first
    records.delete(key)
    records.set(key, existing)
    return existing
  }
  const record = createSongRecord(trackId)
  records.set(key, record)
  while (records.size > KEEP) {
    const oldest = records.keys().next().value
    if (oldest === undefined) break
    records.delete(oldest)
  }
  return record
}
