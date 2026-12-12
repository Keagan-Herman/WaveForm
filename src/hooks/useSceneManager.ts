import { useEffect, useRef } from 'react'
import { useVisualiserStore, type LayerKey, type VisualLayer } from '@/stores/visualiserStore'

/** Every layer off; each scene below turns on what it shows. */
const ALL_OFF: Record<LayerKey, number> = {
  orb: 0,
  terrain: 0,
  particles: 0,
  presets: 0,
  albumGravity: 0,
  emberFlow: 0,
  ridgelines: 0,
  flyover: 0,
  tunnel: 0,
  fluid: 0,
  albumDissolve: 0,
  attractor: 0,
  songTree: 0,
  songLandscape: 0,
  songSkyline: 0,
}

const SCENE_CONFIGS: Record<VisualLayer, Record<LayerKey, number>> = {
  Ambient: { ...ALL_OFF, terrain: 1, particles: 0.5, albumGravity: 1 },
  Energy: { ...ALL_OFF, orb: 1, particles: 1 },
  Minimal: { ...ALL_OFF, particles: 0.2 },
  Presets: { ...ALL_OFF, presets: 1 },
  Ember: { ...ALL_OFF, emberFlow: 1 },
  Ridgelines: { ...ALL_OFF, ridgelines: 1 },
  Flyover: { ...ALL_OFF, flyover: 1 },
  Tunnel: { ...ALL_OFF, tunnel: 1 },
  Fluid: { ...ALL_OFF, fluid: 1 },
  Album: { ...ALL_OFF, albumDissolve: 1 },
  Attractor: { ...ALL_OFF, attractor: 1 },
  Tree: { ...ALL_OFF, songTree: 1 },
  Landscape: { ...ALL_OFF, songLandscape: 1 },
  Skyline: { ...ALL_OFF, songSkyline: 1 },
}

/** Fraction of the remaining distance covered per 60 fps frame (the original tuning). */
const LERP_PER_FRAME = 0.02
/** Below this distance a layer snaps to its target, so fades actually finish at 0 or 1. */
const SNAP_EPSILON = 0.005
/** Ignore long gaps (tab in background) so a fade doesn't jump to the end in one frame. */
const MAX_DELTA_S = 0.1

export function useSceneManager() {
  const autoCycle = useVisualiserStore(state => state.autoCycle)
  const visualLayer = useVisualiserStore(state => state.visualLayer)
  const cycleVisualLayer = useVisualiserStore(state => state.cycleVisualLayer)
  const setAllLayerOpacities = useVisualiserStore(state => state.setAllLayerOpacities)

  const targetOpacities = useRef<Record<LayerKey, number>>(SCENE_CONFIGS[visualLayer])
  const currentOpacities = useRef<Record<LayerKey, number>>({ ...SCENE_CONFIGS[visualLayer] })

  // The store's default opacities don't match any scene, so sync it to the starting
  // scene once. Otherwise the first scene shows layers its config turns off.
  useEffect(() => {
    setAllLayerOpacities({ ...currentOpacities.current })
  }, [setAllLayerOpacities])

  // Auto-cycle logic
  useEffect(() => {
    if (!autoCycle) return

    const interval = setInterval(() => {
      cycleVisualLayer()
    }, 30000)

    return () => clearInterval(interval)
  }, [autoCycle, cycleVisualLayer])

  // Fade loop. It only runs while some layer is still moving toward its target, then stops,
  // so a settled scene costs nothing per frame. A scene change starts it again.
  const frameIdRef = useRef<number | null>(null)

  useEffect(() => {
    targetOpacities.current = SCENE_CONFIGS[visualLayer]

    // In fullscreen with post-processing on, SceneDissolve blends from a snapshot of the old
    // scene, so the layers switch at once and the old ones unmount straight away. Rendering
    // both scenes through a long opacity fade cost the most GPU time of any moment in the app.
    // On Low quality there is no post-processing, so the opacity fade stays.
    const { isFullscreen, quality } = useVisualiserStore.getState()
    if (isFullscreen && quality !== 'Low') {
      if (frameIdRef.current !== null) cancelAnimationFrame(frameIdRef.current)
      frameIdRef.current = null
      currentOpacities.current = { ...targetOpacities.current }
      setAllLayerOpacities({ ...targetOpacities.current })
      return
    }

    if (frameIdRef.current !== null) return

    let lastTime = performance.now()

    const update = (now: number) => {
      const deltaS = Math.min((now - lastTime) / 1000, MAX_DELTA_S)
      lastTime = now
      // Frame-rate independent version of "move 2% of the way each 60 fps frame"
      const lerpAmount = 1 - Math.pow(1 - LERP_PER_FRAME, deltaS * 60)

      const updates: Partial<Record<LayerKey, number>> = {}
      let hasChanges = false

      for (const key of Object.keys(targetOpacities.current) as LayerKey[]) {
        const target = targetOpacities.current[key]
        const current = currentOpacities.current[key]
        if (current === target) continue

        const diff = target - current
        const next = Math.abs(diff) <= SNAP_EPSILON ? target : current + diff * lerpAmount
        currentOpacities.current[key] = next
        updates[key] = next
        hasChanges = true
      }

      if (!hasChanges) {
        frameIdRef.current = null
        return
      }

      setAllLayerOpacities(updates)
      frameIdRef.current = requestAnimationFrame(update)
    }

    frameIdRef.current = requestAnimationFrame(update)
  }, [visualLayer, setAllLayerOpacities])

  // Stop any running fade on unmount
  useEffect(
    () => () => {
      if (frameIdRef.current !== null) cancelAnimationFrame(frameIdRef.current)
      frameIdRef.current = null
    },
    []
  )
}
