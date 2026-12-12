import { useEffect, useMemo } from 'react'
import { useFrame } from '@react-three/fiber'
import { useVisualiserStore } from '@/stores/visualiserStore'
import { FeedbackEffect } from './FeedbackEffect'

/**
 * Motion trails for the fullscreen EffectComposer. Put it first among the effects.
 *
 * It fades out while the Presets layer shows, because Butterchurn already runs its own
 * feedback and two loops on top of each other smear into mush.
 */
export function FeedbackTrails() {
  const effect = useMemo(() => new FeedbackEffect(), [])

  useEffect(() => () => effect.dispose(), [effect])

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const apply = () => {
      effect.reducedMotion = query.matches
    }
    apply()
    query.addEventListener('change', apply)
    return () => query.removeEventListener('change', apply)
  }, [effect])

  // Default priority: runs before the composer renders
  useFrame(() => {
    const { trailsEnabled, presetsOpacity, bassPower } = useVisualiserStore.getState()
    effect.strength = trailsEnabled ? 1 - presetsOpacity : 0
    effect.drive = bassPower
  })

  return <primitive object={effect} dispose={null} />
}
