import React, { useEffect } from 'react'
import { useAudioSourceStore } from '@/stores/audioSourceStore'
import type { AlbumColour } from '@/hooks/useAlbumColour'

/**
 * Lets the visuals follow the sound of another browser tab, such as a full song playing on a
 * streaming site. Desktop Chrome and Edge only; hidden where the browser can't share tab audio.
 */

const ERROR_TEXT: Record<'unsupported' | 'no-audio' | 'failed', { label: string; hint: string }> = {
  'no-audio': {
    label: 'No tab sound',
    hint: 'Share a Chrome tab and leave "Also share tab audio" ticked in the picker.',
  },
  unsupported: {
    label: 'Not supported',
    hint: 'Sharing tab audio needs desktop Chrome or Edge.',
  },
  failed: {
    label: 'Could not share',
    hint: 'The browser would not share that tab. Try another tab.',
  },
}

const ERROR_MS = 8000

export function TabAudioButton({
  accent,
  buttonStyle,
}: {
  accent: AlbumColour
  buttonStyle: React.CSSProperties
}) {
  const tabSupported = useAudioSourceStore(state => state.tabSupported)
  const tabActive = useAudioSourceStore(state => state.tabActive)
  const tabError = useAudioSourceStore(state => state.tabError)
  const startTab = useAudioSourceStore(state => state.startTab)
  const stopTab = useAudioSourceStore(state => state.stopTab)
  const nextTabBuild = useAudioSourceStore(state => state.nextTabBuild)
  const clearTabError = useAudioSourceStore(state => state.clearTabError)

  useEffect(() => {
    if (!tabError) return
    const id = setTimeout(clearTabError, ERROR_MS)
    return () => clearTimeout(id)
  }, [tabError, clearTabError])

  if (!tabSupported) return null

  if (tabActive) {
    return (
      <>
        <button
          onClick={nextTabBuild}
          title="Start a new build, for when the song in the shared tab changes"
          aria-label="Start a new build"
          style={{ ...buttonStyle, padding: '0.35rem 0.6rem', minWidth: 0 }}
        >
          ↻
        </button>
        <button
          onClick={stopTab}
          title="Stop following the shared tab"
          style={{
            ...buttonStyle,
            background: `${accent.hex}15`,
            borderColor: `${accent.hex}50`,
            color: accent.hex,
          }}
        >
          Stop tab audio
        </button>
      </>
    )
  }

  const error = tabError ? ERROR_TEXT[tabError] : null
  return (
    <>
      {error && (
        <span role="status" title={error.hint} style={styles.error}>
          {error.label}
        </span>
      )}
      <button
        onClick={() => void startTab()}
        title={
          error?.hint ??
          'Play a full song in another Chrome tab, then share that tab so its sound drives the visuals'
        }
        style={buttonStyle}
      >
        Tab audio
      </button>
    </>
  )
}

const styles: Record<string, React.CSSProperties> = {
  error: {
    fontSize: '0.65rem',
    letterSpacing: '0.05em',
    color: '#ff8a80',
    whiteSpace: 'nowrap',
    cursor: 'help',
  },
}
