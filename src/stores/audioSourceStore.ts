import { create } from 'zustand'
import {
  audioEngine,
  canCaptureTabAudio,
  TabCaptureError,
  TAB_BUILD_SECONDS,
  TAB_SHOWCASE_SECONDS,
  type TabCaptureReason,
} from '@/audio/AudioEngine'
import { usePlayerStore } from './playerStore'

/**
 * Which sound drives the visuals: the app's own player, or another browser tab the user shared.
 * The audio itself stays in audioEngine; this only holds what the interface needs to show.
 */

interface AudioSourceStore {
  /** True while a shared tab's sound drives the visuals */
  tabActive: boolean
  /** While a tab is shared, the id the build-up modes build from. Changes with each new build. */
  tabBuildId: string | null
  /** Why the last attempt to share a tab failed, cleared on the next attempt */
  tabError: Exclude<TabCaptureReason, 'cancelled'> | null
  /** Whether this browser can share a tab's sound at all */
  tabSupported: boolean
  startTab: () => Promise<void>
  stopTab: () => void
  /** Start a fresh build from the shared tab now */
  nextTabBuild: () => void
  clearTabError: () => void
}

const CHECK_MS = 1000
let timer: ReturnType<typeof setInterval> | null = null

function stopTimer() {
  if (timer !== null) clearInterval(timer)
  timer = null
}

export const useAudioSourceStore = create<AudioSourceStore>((set, get) => ({
  tabActive: false,
  tabBuildId: null,
  tabError: null,
  tabSupported: canCaptureTabAudio(),

  startTab: async () => {
    set({ tabError: null })
    try {
      await audioEngine.startTabCapture(() => {
        // The user stopped sharing, from here or from the browser's own bar
        stopTimer()
        set({ tabActive: false, tabBuildId: null })
      })
    } catch (err) {
      const reason = err instanceof TabCaptureError ? err.reason : 'failed'
      if (reason !== 'cancelled') set({ tabError: reason })
      return
    }

    // The player and a shared tab would fight over the visuals, so the player pauses
    usePlayerStore.getState().pause()
    set({ tabActive: true, tabBuildId: audioEngine.liveSessionId })
    stopTimer()
    timer = setInterval(() => {
      if (!audioEngine.isTabCapturing) return
      if (audioEngine.tabBuildSeconds >= TAB_BUILD_SECONDS + TAB_SHOWCASE_SECONDS) {
        get().nextTabBuild()
      }
    }, CHECK_MS)
  },

  stopTab: () => {
    // The engine's onEnded callback clears the state
    audioEngine.stopTabCapture()
    stopTimer()
    set({ tabActive: false, tabBuildId: null })
  },

  nextTabBuild: () => {
    audioEngine.restartTabBuild()
    set({ tabBuildId: audioEngine.liveSessionId })
  },

  clearTabError: () => set({ tabError: null }),
}))

/** True while sound is driving the visuals, from the player or a shared tab */
export function useAudioLive(): boolean {
  const isPlaying = usePlayerStore(state => state.isPlaying)
  const tabActive = useAudioSourceStore(state => state.tabActive)
  return isPlaying || tabActive
}
