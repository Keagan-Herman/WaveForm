import { useEffect, useMemo } from 'react'
import { useVisualiserStore } from '@/stores/visualiserStore'
import { SceneDissolveEffect } from './SceneDissolveEffect'

/**
 * Scene-change dissolve for the fullscreen EffectComposer. Put it last among the effects.
 * It watches visualLayer itself, so changing scenes doesn't re-render the scene tree.
 */
export function SceneDissolve({ edgeColor }: { edgeColor: string }) {
  const effect = useMemo(() => new SceneDissolveEffect(), [])

  useEffect(() => () => effect.dispose(), [effect])

  useEffect(() => {
    effect.setEdgeColor(edgeColor)
  }, [effect, edgeColor])

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const apply = () => effect.setReducedMotion(query.matches)
    apply()
    query.addEventListener('change', apply)
    return () => query.removeEventListener('change', apply)
  }, [effect])

  useEffect(
    () =>
      useVisualiserStore.subscribe(
        state => state.visualLayer,
        () => effect.start()
      ),
    [effect]
  )

  return <primitive object={effect} dispose={null} />
}
