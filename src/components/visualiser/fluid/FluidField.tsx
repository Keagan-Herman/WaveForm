import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { useVisualiserStore, type QualityLevel } from '@/stores/visualiserStore'
import { ambientSplat, planBeatSplats } from '@/lib/fluidPlan'
import type { AlbumColour } from '@/hooks/useAlbumColour'
import { FluidSim, type FluidSettings } from './FluidSim'

/**
 * Fluid: ink in water, stirred by the music. Every beat throws splats of the cover's colours
 * into a real fluid simulation, harder and wider with more bass; between beats a slow emitter
 * keeps it turning, faster when the mids are busy.
 *
 * The solver (FluidSim) runs in this component's useFrame, before the composer renders, and
 * the result is drawn on an opaque full-screen quad like the background.
 */

const QUALITY: Record<
  QualityLevel,
  Pick<FluidSettings, 'simResolution' | 'dyeResolution' | 'pressureIterations'> & {
    beatSplats: number
  }
> = {
  Low: { simResolution: 64, dyeResolution: 256, pressureIterations: 12, beatSplats: 1 },
  Medium: { simResolution: 96, dyeResolution: 512, pressureIterations: 20, beatSplats: 2 },
  Epic: { simResolution: 128, dyeResolution: 1024, pressureIterations: 25, beatSplats: 3 },
}

const SHARED: Omit<FluidSettings, 'simResolution' | 'dyeResolution' | 'pressureIterations'> = {
  densityDissipation: 0.9,
  velocityDissipation: 0.25,
  pressureKeep: 0.8,
  curl: 25,
}

/** Radians per second the ambient emitter circles at rest, and extra per unit of mid energy */
const AMBIENT_TURN_PER_S = 0.5
const AMBIENT_TURN_MID_PER_S = 1.5
/** A long frame (tab switch) would blow the solver up, so cap the step */
const MAX_STEP_S = 1 / 30

function settingsFor(quality: QualityLevel): FluidSettings {
  const { simResolution, dyeResolution, pressureIterations } = QUALITY[quality]
  return { simResolution, dyeResolution, pressureIterations, ...SHARED }
}

const displayVertex = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

const displayFragment = /* glsl */ `
  uniform sampler2D uDye;
  uniform vec2 uTexel;
  uniform vec3 uDeep;
  uniform float uOpacity;
  varying vec2 vUv;

  void main() {
    vec3 c = texture2D(uDye, vUv).rgb;
    // Light the dye as if it had thickness, so swirls read as folds rather than flat colour
    float l = length(texture2D(uDye, vUv - vec2(uTexel.x, 0.0)).rgb);
    float r = length(texture2D(uDye, vUv + vec2(uTexel.x, 0.0)).rgb);
    float t = length(texture2D(uDye, vUv + vec2(0.0, uTexel.y)).rgb);
    float b = length(texture2D(uDye, vUv - vec2(0.0, uTexel.y)).rgb);
    vec3 n = normalize(vec3(r - l, t - b, length(uTexel)));
    float shade = clamp(n.z + 0.7, 0.7, 1.0);
    gl_FragColor = vec4(uDeep + c * shade, uOpacity);
  }
`

export function FluidField({ accent }: { accent: AlbumColour }) {
  const gl = useThree(state => state.gl)
  const size = useThree(state => state.size)
  const quality = useVisualiserStore(state => state.quality)
  const simRef = useRef<FluidSim | null>(null)
  const materialRef = useRef<THREE.ShaderMaterial>(null)
  const state = useRef({ wasBeat: false, angle: 0 })

  const aspect = size.width / Math.max(1, size.height)

  // Create the solver once per renderer; later size and quality changes only resize it
  useEffect(() => {
    const sim = new FluidSim(gl, settingsFor(useVisualiserStore.getState().quality), 1)
    simRef.current = sim
    return () => {
      simRef.current = null
      sim.dispose()
    }
  }, [gl])

  useEffect(() => {
    simRef.current?.resize(aspect, settingsFor(quality))
  }, [aspect, quality])

  const uniforms = useMemo(
    () => ({
      uDye: { value: null as THREE.Texture | null },
      uTexel: { value: new THREE.Vector2() },
      uDeep: { value: new THREE.Color() },
      uOpacity: { value: 1 },
    }),
    []
  )

  const deep = useMemo(
    () => new THREE.Color(accent.palette.background).multiplyScalar(0.4),
    [accent.palette.background]
  )
  const swatches = useMemo(
    () => accent.swatches.map(hex => new THREE.Color(hex)),
    [accent.swatches]
  )
  const dye = useMemo(() => new THREE.Color(), [])

  // Default priority, so the solver has stepped before the composer draws the frame
  useFrame((_, delta) => {
    const sim = simRef.current
    const material = materialRef.current
    if (!sim || !material) return
    const dt = Math.min(Math.max(delta, 0), MAX_STEP_S)
    const { fluidOpacity, bassPower, midPower, beat, beatConfidence } =
      useVisualiserStore.getState()
    const s = state.current

    const previousTarget = gl.getRenderTarget()

    // Beat splats on the rising edge of each beat
    if (beat && !s.wasBeat) {
      const splats = planBeatSplats(
        QUALITY[useVisualiserStore.getState().quality].beatSplats,
        bassPower,
        beatConfidence,
        Math.random
      )
      for (const p of splats) {
        dye.copy(swatches[p.swatch % swatches.length]).multiplyScalar(p.brightness)
        sim.splat(p.x, p.y, p.dx, p.dy, dye, p.radius)
      }
    }
    s.wasBeat = beat

    // The slow emitter between beats
    s.angle =
      (s.angle + dt * (AMBIENT_TURN_PER_S + midPower * AMBIENT_TURN_MID_PER_S)) % (Math.PI * 2)
    const a = ambientSplat(s.angle, midPower)
    dye.copy(swatches[0]).multiplyScalar(a.brightness)
    sim.splat(a.x, a.y, a.dx, a.dy, dye, a.radius)

    if (dt > 0) sim.step(dt)
    gl.setRenderTarget(previousTarget)

    const u = material.uniforms
    u.uDye.value = sim.dye
    u.uTexel.value.copy(sim.dyeTexelSize)
    u.uDeep.value.copy(deep)
    u.uOpacity.value = fluidOpacity
    material.transparent = fluidOpacity < 1
  })

  return (
    <mesh renderOrder={-1000} frustumCulled={false} raycast={() => null}>
      <planeGeometry args={[2, 2]} />
      <shaderMaterial
        ref={materialRef}
        vertexShader={displayVertex}
        fragmentShader={displayFragment}
        uniforms={uniforms}
        depthTest={false}
        depthWrite={false}
      />
    </mesh>
  )
}
