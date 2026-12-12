import { useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { useReducedMotion } from 'framer-motion'
import * as THREE from 'three'
import { useVisualiserStore } from '@/stores/visualiserStore'
import { brightnessShift } from '@/lib/palette'
import type { AlbumColour } from '@/hooks/useAlbumColour'
import { HISTORY_GLSL, advanceHistory, historyUniforms } from './spectrumHistoryTexture'

/**
 * Tunnel: a full-screen shader tunnel you travel down.
 *
 * The walls carry the spectrum history, so each moment of the song appears at the far end and
 * rushes past you as it ages. The angle around the tunnel is frequency: bass on the left and
 * right walls, treble on the roof and floor. Rings travel down the tunnel at one per beat of
 * the detected tempo and flash on beats, the bass breathes the walls in and out, and the
 * tunnel turns slowly, faster when the mids are busy.
 *
 * This replaces the old 40-mesh ring tunnel, which was never mounted. It is one opaque quad
 * in clip space, like the background, so the orbiting camera does not affect it.
 */

const CONFIG = {
  /** Depth (1 / radius) where the newest row sits; beyond it the tunnel fades to dark */
  NEWEST_DEPTH: 8,
  /** Depth of the nearest wall, at the screen corners on a wide screen */
  NEAREST_DEPTH: 0.45,
  /** Ring rate when no tempo has been detected, in rings per second */
  DEFAULT_RINGS_PER_S: 1,
  RINGS_PER_DEPTH: 0.9,
  /** Radians per second the tunnel turns at rest, and extra per unit of mid energy */
  TWIST_PER_S: 0.12,
  TWIST_MID_PER_S: 0.35,
  /** How far the vanishing point wanders, in half-screen heights */
  WANDER: 0.12,
  BEAT_DECAY_S: 0.18,
}

const vertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

const fragmentShader = /* glsl */ `
  ${HISTORY_GLSL}

  uniform float uAspect;
  uniform vec2 uCentre;
  uniform float uTwist;
  uniform float uTravel;
  uniform float uPhase;
  uniform float uBass;
  uniform float uBeat;
  uniform float uNewestDepth;
  uniform float uRowDepth;
  uniform float uRingsPerDepth;
  uniform vec3 uDeep;
  uniform vec3 uSecondary;
  uniform vec3 uAccent;
  uniform float uOpacity;

  varying vec2 vUv;

  const float PI = 3.14159265;

  void main() {
    vec2 p = (vUv - 0.5) * 2.0 * vec2(uAspect, 1.0) - uCentre;
    float r = max(length(p), 1e-3);
    float angle = atan(p.y, p.x) + uTwist;
    angle = mod(angle + PI, 2.0 * PI) - PI;

    // Bass pushes the walls out, which reads as the tunnel breathing
    float radius = 1.0 + uBass * 0.22;
    float depth = radius / r;

    // Walls: depth is age (newest far away), angle is frequency
    float age = (uNewestDepth - depth) / uRowDepth - uPhase;
    float across = abs(angle) / PI;            // 0 on the right, 1 on the left
    float freq = 1.0 - abs(across * 2.0 - 1.0); // 0 (bass) at the sides, 1 (treble) top and bottom
    float level = age < 0.0 ? 0.0 : historyAt(freq, age);

    vec3 wall = mix(uDeep, uSecondary * 0.45, smoothstep(0.05, 0.5, level));
    wall = mix(wall, uAccent * 1.3, smoothstep(0.45, 0.9, level));
    wall += uAccent * pow(level, 6.0) * 2.0;

    // Faint lines along the tunnel
    float spokes = abs(fract(angle / (2.0 * PI) * 24.0) - 0.5);
    float spokeWidth = fwidth(angle / (2.0 * PI) * 24.0) * 1.5;
    wall += uSecondary * smoothstep(0.5 - spokeWidth, 0.5, spokes) * 0.06;

    // Rings, one per beat, travelling toward you and flashing on the beat
    float ringCoord = depth * uRingsPerDepth + uTravel;
    float ringWidth = fwidth(ringCoord) * 1.5;
    float ring = smoothstep(0.5 - ringWidth, 0.5, abs(fract(ringCoord) - 0.5));
    wall += uAccent * ring * (0.5 + uBeat * 2.5);

    // Darken into the distance
    float far = 1.0 - smoothstep(uNewestDepth * 0.6, uNewestDepth * 1.1, depth);
    vec3 color = wall * far;

    // Glow at the vanishing point
    color += uSecondary * exp(-r * 7.0) * (0.25 + uBass * 0.8);

    gl_FragColor = vec4(color, uOpacity);
  }
`

export function WaveformTunnel({ accent }: { accent: AlbumColour }) {
  const materialRef = useRef<THREE.ShaderMaterial>(null)
  const size = useThree(state => state.size)
  const reducedMotion = useReducedMotion()
  const motion = useRef({ twist: 0, travel: 0, beat: 0 })

  const uniforms = useMemo(
    () => ({
      ...historyUniforms(),
      uAspect: { value: 1 },
      uCentre: { value: new THREE.Vector2() },
      uTwist: { value: 0 },
      uTravel: { value: 0 },
      uPhase: { value: 0 },
      uBass: { value: 0 },
      uBeat: { value: 0 },
      uNewestDepth: { value: CONFIG.NEWEST_DEPTH },
      uRowDepth: { value: 1 },
      uRingsPerDepth: { value: CONFIG.RINGS_PER_DEPTH },
      uDeep: { value: new THREE.Color() },
      uSecondary: { value: new THREE.Color() },
      uAccent: { value: new THREE.Color() },
      uOpacity: { value: 1 },
    }),
    []
  )

  const deep = useMemo(
    () => new THREE.Color(accent.palette.background).multiplyScalar(0.5),
    [accent.palette.background]
  )
  const secondary = useMemo(() => new THREE.Color(accent.swatches[1]), [accent.swatches])
  const accentBase = useMemo(() => new THREE.Color(accent.palette.accent), [accent.palette.accent])

  useFrame(({ clock }, delta) => {
    const material = materialRef.current
    if (!material) return
    const dt = Math.min(delta, 0.1)
    const { tunnelOpacity, bassPower, midPower, beat, beatConfidence, bpm, spectralCentroid } =
      useVisualiserStore.getState()
    const history = advanceHistory(clock.elapsedTime)
    const m = motion.current

    const ringsPerS = bpm > 0 ? bpm / 60 : CONFIG.DEFAULT_RINGS_PER_S
    m.travel = (m.travel + dt * ringsPerS) % 1000
    m.beat *= Math.exp(-dt / CONFIG.BEAT_DECAY_S)
    if (beat) m.beat = Math.max(m.beat, 0.4 + 0.6 * beatConfidence)
    if (!reducedMotion) m.twist += dt * (CONFIG.TWIST_PER_S + midPower * CONFIG.TWIST_MID_PER_S)

    const u = material.uniforms
    u.uHead.value = history.head
    u.uPhase.value = history.phase
    u.uAspect.value = size.width / Math.max(1, size.height)
    // Spread the rows of history from the newest depth out to the nearest wall
    u.uRowDepth.value = (CONFIG.NEWEST_DEPTH - CONFIG.NEAREST_DEPTH) / (history.rows - 1)
    u.uTwist.value = m.twist
    u.uTravel.value = m.travel
    u.uBass.value = bassPower
    u.uBeat.value = m.beat
    u.uOpacity.value = tunnelOpacity
    material.transparent = tunnelOpacity < 1

    const t = clock.elapsedTime
    const wander = reducedMotion ? 0 : CONFIG.WANDER
    u.uCentre.value.set(Math.sin(t * 0.31) * wander, Math.sin(t * 0.23 + 1) * wander)

    u.uDeep.value.copy(deep)
    u.uSecondary.value.copy(secondary)
    u.uAccent.value.lerpColors(accentBase, secondary, brightnessShift(spectralCentroid))
  })

  return (
    <mesh renderOrder={-1000} frustumCulled={false} raycast={() => null}>
      <planeGeometry args={[2, 2]} />
      <shaderMaterial
        ref={materialRef}
        vertexShader={vertexShader}
        fragmentShader={fragmentShader}
        uniforms={uniforms}
        depthTest={false}
        depthWrite={false}
      />
    </mesh>
  )
}
