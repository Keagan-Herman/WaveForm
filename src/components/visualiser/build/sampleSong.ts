import { audioEngine } from '@/audio/AudioEngine'
import { useVisualiserStore } from '@/stores/visualiserStore'
import { recordFrame, songProgress, songRecordFor, type SongRecord } from '@/lib/songRecord'

/**
 * Shared by the build-up modes. Call once per frame from useFrame: it returns the current
 * track's recording and how far through the song playback is, and records this frame's audio
 * features into it while the song plays.
 *
 * Two build-up modes can be mounted at once during a scene change, so each recording takes
 * one frame's features only once per frame; otherwise beats would count twice.
 */

const SAME_FRAME_MS = 4
const lastSample = new WeakMap<SongRecord, { at: number; beat: boolean }>()

export interface SongSample {
  record: SongRecord
  /** 0 at the start of the loaded audio, 1 at its end */
  progress: number
  playing: boolean
}

export function sampleSong(trackId: string | number | null): SongSample | null {
  if (trackId === null) return null
  const record = songRecordFor(trackId)
  const playback = audioEngine.getPlayback()
  if (!playback) return { record, progress: 0, playing: false }

  const progress = songProgress(playback.time, playback.duration)
  const now = performance.now()
  const last = lastSample.get(record)
  if (!last || now - last.at > SAME_FRAME_MS) {
    const { bassPower, midPower, treblePower, spectralFlux, spectralCentroid, beat } =
      useVisualiserStore.getState()
    if (playback.playing) {
      recordFrame(
        record,
        progress,
        {
          bass: bassPower,
          mid: midPower,
          treble: treblePower,
          flux: spectralFlux,
          centroid: spectralCentroid,
        },
        beat && !(last?.beat ?? false)
      )
    }
    lastSample.set(record, { at: now, beat })
  }
  return { record, progress, playing: playback.playing }
}
