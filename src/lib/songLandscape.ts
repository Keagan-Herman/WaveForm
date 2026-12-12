/**
 * songLandscape.ts
 *
 * Turns a song's recording (songRecord.ts) into a height map: one column per slot of the song,
 * one row per frequency band, low bands first. The Landscape mode draws it as a mountain range
 * laid down left to right as the song plays.
 *
 * Heights are bytes (0 to 255) so the map uploads as a small single-channel texture that the
 * GPU can filter smoothly. A column is written again whenever its slot hears more frames, so
 * the column under the playhead rises live and a replayed part settles to its new average.
 */

import { SONG_SLOTS, SPECTRUM_BANDS, readSlotSpectrum, type SongRecord } from './songRecord'

export interface LandscapeMap {
  /** SPECTRUM_BANDS rows of SONG_SLOTS columns, row-major, as the texture expects */
  heights: Uint8Array
  /** Per column: the frame count it was last written at, plus one; 0 if never written */
  written: Int32Array
}

export function createLandscapeMap(): LandscapeMap {
  return {
    heights: new Uint8Array(SONG_SLOTS * SPECTRUM_BANDS),
    written: new Int32Array(SONG_SLOTS),
  }
}

/** Display levels rarely reach the ends of 0 to 1, so spread the useful part over the range */
const LEVEL_FLOOR = 0.15
const LEVEL_CEILING = 0.9

/** A band level (0 to 1) as a height byte. Smooth, rising, and 0 for silence. */
export function levelToHeight(level: number): number {
  const t = Math.min(1, Math.max(0, (level - LEVEL_FLOOR) / (LEVEL_CEILING - LEVEL_FLOOR)))
  const eased = t * t * (3 - 2 * t)
  return Math.round(eased * 255)
}

const column = new Float32Array(SPECTRUM_BANDS)

/**
 * Write every column up to and including currentSlot whose slot has changed since it was last
 * written. Returns true if any byte may have changed, so the caller knows to upload.
 */
export function syncLandscape(record: SongRecord, map: LandscapeMap, currentSlot: number): boolean {
  const last = Math.min(SONG_SLOTS - 1, Math.max(-1, currentSlot))
  let changed = false
  for (let i = 0; i <= last; i++) {
    const stamp = record.spectrumFrames[i] + record.frames[i] + 1
    if (map.written[i] === stamp) continue
    map.written[i] = stamp
    readSlotSpectrum(record, i, column)
    for (let b = 0; b < SPECTRUM_BANDS; b++) {
      map.heights[b * SONG_SLOTS + i] = levelToHeight(column[b])
    }
    changed = true
  }
  return changed
}
