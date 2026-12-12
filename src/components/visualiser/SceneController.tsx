import { useRef, useEffect } from 'react'
import { useThree, useFrame } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import * as THREE from 'three'
// @ts-expect-error - three-stdlib type resolution issue in this environment
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib'
import { useVisualiserStore } from '@/stores/visualiserStore'
import { createSpring, criticalDamping, stepSpring } from '@/lib/spring'

/** Field-of-view kick on a beat, as a starting speed in degrees a second (peaks near 3°). */
const BEAT_KICK_DEG_PER_S = 55
/** Slightly under-damped, so the punch settles with one small rebound. */
const FOV_STIFFNESS = 140
const FOV_DAMPING = 12
/** How quickly the idle drift speed follows the bass. */
const DRIFT_STIFFNESS = 4

/**
 * SceneController Logic:
 * - Provides OrbitControls for immersive navigation (zoom, rotate).
 * - Implements a "return to auto-pilot" feature that slowly restarts rotation
 *   after user interaction ceases. The drift speeds up a little with the bass.
 * - Beat camera: strong beats punch the field of view in, and a spring brings it back.
 *   Springs are stepped by delta time, so the motion is the same at any frame rate.
 * - Uses high damping for a premium, heavy-weight cinematic feel.
 */
export function SceneController() {
  const controlsRef = useRef<OrbitControlsImpl>(null)
  const lastInteractionTime = useRef(0)
  const isInteractingRef = useRef(false)
  const { camera } = useThree()

  const baseFov = useRef<number | null>(null)
  const fovSpring = useRef(createSpring(0))
  const driftSpring = useRef(createSpring(0.7))
  const lastBeat = useRef(false)
  const reducedMotion = useRef(false)

  useEffect(() => {
    // Initial camera placement for better perspective
    camera.position.set(0, 5, 15)
    camera.lookAt(0, 0, 0)
  }, [camera])

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const apply = () => {
      reducedMotion.current = query.matches
    }
    apply()
    query.addEventListener('change', apply)
    return () => query.removeEventListener('change', apply)
  }, [])

  useFrame((state, delta) => {
    if (!controlsRef.current) return

    const time = state.clock.elapsedTime
    const { beat, beatConfidence, bassPower, beatCameraEnabled } = useVisualiserStore.getState()

    if (isInteractingRef.current) {
      lastInteractionTime.current = time
    }

    // Auto-pilot logic: if no interaction for 5 seconds, slowly resume auto-rotation.
    // The drift runs a little faster when the bass is heavy and slower in quiet passages.
    const drift = stepSpring(
      driftSpring.current,
      0.7 + bassPower * 0.8,
      DRIFT_STIFFNESS,
      criticalDamping(DRIFT_STIFFNESS),
      delta
    )
    const idleTime = time - lastInteractionTime.current
    if (idleTime > 5) {
      const autoRotateSpeed = Math.min((idleTime - 5) * 0.05, 0.5) * drift
      controlsRef.current.autoRotate = true
      controlsRef.current.autoRotateSpeed = autoRotateSpeed
    } else {
      controlsRef.current.autoRotate = false
    }

    // Beat camera: field-of-view punch on the rising edge of a beat
    if (camera instanceof THREE.PerspectiveCamera) {
      if (baseFov.current === null) baseFov.current = camera.fov
      const kickAllowed = beatCameraEnabled && !reducedMotion.current
      if (beat && !lastBeat.current && kickAllowed) {
        fovSpring.current.velocity -= BEAT_KICK_DEG_PER_S * (0.4 + 0.6 * beatConfidence)
      }
      const offset = stepSpring(fovSpring.current, 0, FOV_STIFFNESS, FOV_DAMPING, delta)
      const fov = baseFov.current + offset
      if (Math.abs(camera.fov - fov) > 1e-4) {
        camera.fov = fov
        camera.updateProjectionMatrix()
      }
    }
    lastBeat.current = beat

    controlsRef.current.update()
  })

  return (
    <OrbitControls
      ref={controlsRef}
      onStart={() => {
        isInteractingRef.current = true
      }}
      onEnd={() => {
        isInteractingRef.current = false
      }}
      enableDamping
      dampingFactor={0.05}
      rotateSpeed={0.5}
      zoomSpeed={0.8}
      minDistance={5}
      maxDistance={40}
      makeDefault
    />
  )
}
