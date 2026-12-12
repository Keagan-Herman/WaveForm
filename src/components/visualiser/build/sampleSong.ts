import { audioEngine } from '@/audio/AudioEngine'
import { useVisualiserStore } from '@/stores/visualiserStore'
import { usePlayerStore } from '@/stores/playerStore'
import { useAudioSourceStore } from '@/stores/audioSourceStore'
import {
  SPECTRUM_BANDS,
  recordFrame,
  songProgress,
  songRecordFor,
  type SongRecord,
} from '@/lib/songRecord'

/**
 * Shared by the build-up modes. Call once per frame from useFrame: it returns the current
 * track's (or shared tab's) recording and how far through the song playback is, and records this frame's audio
 * features into it while the song plays.
 *
 * Two build-up modes can be mounted at once during a scene change, so each recording takes
 * one frame's features only once per frame; otherwise beats would count twice.
 */

/**
 * What the build-up modes build from: the shared tab's current build while a tab is shared,
 * otherwise the current track.
 */
export function useBuildSourceId(): string | number | null {
  const trackId = usePlayerStore(state => state.currentTrack?.id ?? null)
  const tabBuildId = useAudioSourceStore(state => state.tabBuildId)
  return tabBuildId ?? trackId
}

const SAME_FRAME_MS = 4
const bands = new Float32Array(SPECTRUM_BANDS)

/** Fold the 128 display bars (0 to 255, log spaced) into SPECTRUM_BANDS values from 0 to 1 */
function readBands(): Float32Array {
  const bars = audioEngine.getFrequencyData()
  const per = bars.length / SPECTRUM_BANDS
  for (let b = 0; b < SPECTRUM_BANDS; b++) {
    const from = Math.floor(b * per)
    const to = Math.max(from + 1, Math.floor((b + 1) * per))
    let sum = 0
    for (let i = from; i < to; i++) sum += bars[i]
    bands[b] = sum / ((to - from) * 255)
  }
  return bands
}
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
        beat && !(last?.beat ?? false),
        readBands()
      )
    }
    lastSample.set(record, { at: now, beat })
  }
  return { record, progress, playing: playback.playing }
}
