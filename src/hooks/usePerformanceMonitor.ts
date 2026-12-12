import { useEffect, useRef } from 'react'

const WINDOW_SIZE = 60

/**
 * usePerformanceMonitor
 *
 * Tracks frame delta times to calculate a rolling average FPS.
 * Calls onDowngrade when FPS stays below the threshold for a sustained period.
 *
 * The rolling FPS lives in a ref, not React state. Setting state from the frame loop
 * re-rendered the component that owns this hook (the App root) whenever the rounded
 * FPS changed, which was most frames.
 */
export function usePerformanceMonitor(
  threshold = 55,
  sustainedMs = 3000,
  onDowngrade?: () => void
) {
  const fpsRef = useRef(60)

  useEffect(() => {
    let animFrameId: number
    // Fixed-size ring buffer with a running sum: no allocations or array shifts per frame
    const deltas = new Float64Array(WINDOW_SIZE)
    let count = 0
    let index = 0
    let sum = 0
    let lastFrameTime = performance.now()
    let lowFpsStart: number | null = null

    const tick = (now: number) => {
      const delta = now - lastFrameTime
      lastFrameTime = now

      sum += delta - deltas[index]
      deltas[index] = delta
      index = (index + 1) % WINDOW_SIZE
      if (count < WINDOW_SIZE) count++

      if (count === WINDOW_SIZE) {
        const currentFps = 1000 / (sum / WINDOW_SIZE)
        fpsRef.current = currentFps

        if (currentFps < threshold) {
          if (lowFpsStart === null) {
            lowFpsStart = now
          } else if (now - lowFpsStart > sustainedMs) {
            onDowngrade?.()
            lowFpsStart = null
            // Reset the window so the next decision uses frames at the new quality
            deltas.fill(0)
            count = 0
            index = 0
            sum = 0
          }
        } else {
          lowFpsStart = null
        }
      }

      animFrameId = requestAnimationFrame(tick)
    }

    animFrameId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(animFrameId)
  }, [threshold, sustainedMs, onDowngrade])

  return fpsRef
}
