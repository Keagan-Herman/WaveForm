import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { useReducedMotion } from 'framer-motion'
import * as THREE from 'three'
import { useVisualiserStore, type QualityLevel } from '@/stores/visualiserStore'
import { usePlayerStore } from '@/stores/playerStore'
import { createSpring, stepSpring } from '@/lib/spring'
import {
  ATTRACTOR_GLSL,
  attractorForTrack,
  attractorParams,
  flowSpeed,
  traceAttractor,
  type AttractorDef,
  type Params,
} from '@/lib/attractors'
import type { AlbumColour } from '@/hooks/useAlbumColour'
import {
  GPUComputationRenderer,
  HASH_GLSL,
  computeDataType,
  particleGeometry,
  startTexture,
  type Variable,
} from './gpgpu/compute'

/**
 * Attractor: a quarter of a million to a million particles riding a strange attractor
 * (Lorenz, Aizawa, Thomas or Halvorsen; each track gets its own). The music bends the shape:
 * brighter passages move its parameters, bass speeds the flow, and each beat sends a surge
 * along it and makes the whole shape breathe out.
 *
 * Particles live in a float texture on the GPU and are stepped there every frame; the CPU only
 * sets a few uniforms and, every few seconds, traces a short path that new particles start on.
 */

const CONFIG = {
  /** Particles = size squared: about 65 thousand, 262 thousand and a million */
  TEXTURE: { Low: 256, Medium: 512, Epic: 1024 } satisfies Record<QualityLevel, number>,
  /** Point size in CSS pixels at the shape's distance */
  POINT_PX: { Low: 2, Medium: 1.5, Epic: 1.2 } satisfies Record<QualityLevel, number>,
  /** Light per point at 262 thousand; other counts scale so the total brightness stays close */
  GAIN: 0.55,
  GAIN_REF_COUNT: 512 * 512,
  /** The path new particles start on: texture side, and how often it is traced again */
  SEED_SIZE: 64,
  RETRACE_S: 3,
  /** Random offset for a new particle, in world units, so new ones don't sit in a line */
  JITTER_WORLD: 0.02,
  /** Longest frame the simulation takes in one step */
  MAX_STEP_S: 1 / 30,
  /** Beat surge spring, and how far the shape breathes out at full surge */
  SURGE_STIFFNESS: 30,
  SURGE_DAMPING: 8,
  SURGE_KICK: 5,
  BREATH: 0.05,
  /** Seconds to fade in after the shape changes */
  FADE_IN_S: 1,
}

/**
 * Each particle's lifespan in seconds, from its texel. Both shaders need the same answer, so
 * this uses a smooth sequence on whole texel numbers rather than a hash: tiny rounding
 * differences between the two stages then change the result by tiny amounts, not wildly.
 */
const LIFE_GLSL = /* glsl */ `
  float particleLife(vec2 cell) {
    return 2.0 + 6.0 * fract(cell.x * 0.7548776662 + cell.y * 0.5698402910);
  }
`

const simulationShader = /* glsl */ `
  uniform float uKind;
  uniform vec4 uParams;
  uniform vec3 uCenter;
  uniform float uBounds;
  uniform float uDt;
  uniform float uFrameDt;
  uniform float uSeed;
  uniform float uReset;
  uniform float uJitter;
  uniform sampler2D tSeeds;
  uniform float uSeedsSize;

  ${HASH_GLSL}
  ${LIFE_GLSL}
  ${ATTRACTOR_GLSL}

  void main() {
    vec2 uv = gl_FragCoord.xy / resolution.xy;
    vec4 state = texture2D(tPos, uv);
    vec3 p = state.xyz;
    float age = state.w + uFrameDt;
    float life = particleLife(floor(gl_FragCoord.xy));

    // Midpoint step, the same scheme as stepAttractor in lib/attractors.ts
    vec3 a = attractorField(p, uParams);
    p += attractorField(p + a * (uDt * 0.5), uParams) * uDt;

    float dist = length(p - uCenter);
    // NaN fails every comparison, so "not inside" also catches a particle that blew up
    bool escaped = !(dist < uBounds);
    if (uReset > 0.5 || age > life || escaped) {
      vec2 r = vec2(hash12(uv + uSeed), hash12(uv.yx * 1.37 + uSeed));
      vec2 seedUv = (floor(r * uSeedsSize) + 0.5) / uSeedsSize;
      vec3 j = vec3(hash12(uv * 3.1 + uSeed), hash12(uv * 5.7 + uSeed), hash12(uv * 7.3 + uSeed));
      p = texture2D(tSeeds, seedUv).xyz + (j - 0.5) * uJitter;
      // After a reset spread the ages, so the whole shape doesn't respawn at once later
      age = uReset > 0.5 ? hash12(uv * 13.1) * life : 0.0;
    }
    gl_FragColor = vec4(p, age);
  }
`

const vertexShader = /* glsl */ `
  uniform sampler2D tPos;
  uniform float uTexSize;
  uniform float uKind;
  uniform vec4 uParams;
  uniform vec3 uCenter;
  uniform float uSpeedRef;
  uniform float uSize;
  uniform float uBreath;
  uniform vec3 uColA;
  uniform vec3 uColB;
  uniform vec3 uColHot;
  varying vec3 vColor;
  varying float vAlpha;

  ${LIFE_GLSL}
  ${ATTRACTOR_GLSL}

  void main() {
    vec4 state = texture2D(tPos, position.xy);
    vec3 p = state.xyz;
    float age = state.w;
    float life = particleLife(floor(position.xy * uTexSize));
    // Fade in when born and out before dying, so respawns never pop
    vAlpha = smoothstep(0.0, 0.6, age) * (1.0 - smoothstep(life - 0.8, life, age));

    // Colour by speed along the flow: slow stretches take the first colour, fast ones the second
    float speed = length(attractorField(p, uParams)) / uSpeedRef;
    vColor = mix(uColA, uColB, smoothstep(0.3, 1.8, speed));
    vColor = mix(vColor, uColHot, smoothstep(1.6, 3.2, speed) * 0.6);

    p = uCenter + (p - uCenter) * (1.0 + uBreath);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = uSize * clamp(15.0 / -mv.z, 0.6, 2.0);
  }
`

const fragmentShader = /* glsl */ `
  uniform float uGain;
  uniform float uOpacity;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d2 = dot(c, c);
    if (d2 > 0.25) discard;
    gl_FragColor = vec4(vColor * uGain, (1.0 - d2 * 4.0) * vAlpha * uOpacity);
  }
`

interface Sim {
  gpu: GPUComputationRenderer
  pos: Variable
  seeds: THREE.DataTexture
  seedData: Float32Array
}

function createSim(renderer: THREE.WebGLRenderer, size: number): Sim | null {
  const gpu = new GPUComputationRenderer(size, size, renderer)
  gpu.setDataType(computeDataType(renderer))
  // Every particle starts dead, so the first step places them all on the shape
  const start = startTexture(size, (_, out, o) => {
    out[o + 3] = 1e6
  })
  const pos = gpu.addVariable('tPos', simulationShader, start)
  gpu.setVariableDependencies(pos, [pos])

  const seedData = new Float32Array(CONFIG.SEED_SIZE * CONFIG.SEED_SIZE * 4)
  const seeds = new THREE.DataTexture(
    seedData,
    CONFIG.SEED_SIZE,
    CONFIG.SEED_SIZE,
    THREE.RGBAFormat,
    THREE.FloatType
  )
  Object.assign(pos.material.uniforms, {
    uKind: { value: 0 },
    uParams: { value: new THREE.Vector4() },
    uCenter: { value: new THREE.Vector3() },
    uBounds: { value: 1 },
    uDt: { value: 0 },
    uFrameDt: { value: 0 },
    uSeed: { value: 0 },
    uReset: { value: 1 },
    uJitter: { value: 0 },
    tSeeds: { value: seeds },
    uSeedsSize: { value: CONFIG.SEED_SIZE },
  })

  const error = gpu.init()
  if (error) {
    console.warn('[Attractor] GPU particles unavailable:', error)
    gpu.dispose()
    seeds.dispose()
    return null
  }
  return { gpu, pos, seeds, seedData }
}

export function AttractorField({ accent }: { accent: AlbumColour }) {
  const gl = useThree(state => state.gl)
  const quality = useVisualiserStore(state => state.quality)
  const trackId = usePlayerStore(state => state.currentTrack?.id ?? null)
  const reducedMotion = useReducedMotion() ?? false

  const size = CONFIG.TEXTURE[quality]
  const def = attractorForTrack(trackId)

  const simRef = useRef<Sim | null>(null)
  const outerRef = useRef<THREE.Group>(null)
  const innerRef = useRef<THREE.Group>(null)
  const materialRef = useRef<THREE.ShaderMaterial>(null)
  const surge = useRef(createSpring(0))
  const params = useRef<Params>([0, 0, 0, 0])
  const live = useRef({
    def: null as AttractorDef | null,
    wasBeat: false,
    sinceTrace: 0,
    fade: 0,
    reset: true,
  })

  useEffect(() => {
    const sim = createSim(gl, size)
    simRef.current = sim
    live.current.def = null // trace and reset on the first frame
    return () => {
      simRef.current = null
      if (sim) {
        sim.gpu.dispose()
        sim.seeds.dispose()
      }
    }
  }, [gl, size])

  const geometry = useMemo(() => particleGeometry(size), [size])
  useEffect(() => () => geometry.dispose(), [geometry])

  const uniforms = useMemo(
    () => ({
      tPos: { value: null as THREE.Texture | null },
      uTexSize: { value: 1 },
      uKind: { value: 0 },
      uParams: { value: new THREE.Vector4() },
      uCenter: { value: new THREE.Vector3() },
      uSpeedRef: { value: 1 },
      uSize: { value: 1 },
      uBreath: { value: 0 },
      uColA: { value: new THREE.Color() },
      uColB: { value: new THREE.Color() },
      uColHot: { value: new THREE.Color() },
      uGain: { value: 1 },
      uOpacity: { value: 1 },
    }),
    []
  )

  const colours = useMemo(() => {
    const a = new THREE.Color(accent.swatches[0])
    const b = new THREE.Color(accent.swatches[1] ?? accent.swatches[0])
    const hot = a.clone().lerp(new THREE.Color(1, 1, 1), 0.7)
    return { a, b, hot }
  }, [accent.swatches])

  useFrame(({ clock }, delta) => {
    const sim = simRef.current
    const material = materialRef.current
    if (!sim || !material || !outerRef.current || !innerRef.current) return
    const frameDt = Math.min(Math.max(delta, 0), CONFIG.MAX_STEP_S)
    const {
      attractorOpacity,
      bassPower,
      midPower,
      treblePower,
      beat,
      beatConfidence,
      spectralCentroid,
    } = useVisualiserStore.getState()
    const s = live.current

    const k = attractorParams(def, spectralCentroid, params.current)
    const center = def.center(k)
    const u = sim.pos.material.uniforms

    // A new track (or a fresh simulation) gets its shape traced and every particle placed on it
    s.sinceTrace += frameDt
    if (s.def !== def || s.sinceTrace >= CONFIG.RETRACE_S) {
      traceAttractor(def, k, CONFIG.SEED_SIZE * CONFIG.SEED_SIZE, sim.seedData)
      sim.seeds.needsUpdate = true
      s.sinceTrace = 0
      if (s.def !== def) {
        s.def = def
        s.reset = true
        s.fade = 0
      }
    }

    if (beat && !s.wasBeat && !reducedMotion) {
      surge.current.velocity += CONFIG.SURGE_KICK * (0.4 + 0.6 * beatConfidence) * (0.6 + bassPower)
    }
    s.wasBeat = beat
    const surgeValue = stepSpring(
      surge.current,
      0,
      CONFIG.SURGE_STIFFNESS,
      CONFIG.SURGE_DAMPING,
      frameDt
    )

    u.uKind.value = def.kind
    u.uParams.value.set(k[0], k[1], k[2], k[3])
    u.uCenter.value.set(center[0], center[1], center[2])
    u.uBounds.value = def.bounds
    u.uFrameDt.value = frameDt
    u.uDt.value =
      frameDt * def.timeScale * flowSpeed(bassPower, midPower, surgeValue, reducedMotion)
    u.uSeed.value = clock.elapsedTime % 1000
    u.uReset.value = s.reset ? 1 : 0
    u.uJitter.value = CONFIG.JITTER_WORLD / def.scale
    sim.gpu.compute()
    s.reset = false

    s.fade = Math.min(1, s.fade + frameDt / CONFIG.FADE_IN_S)

    // Stand the shape up where its long axis is z, then centre and scale it
    outerRef.current.rotation.x = def.zUp ? -Math.PI / 2 : 0
    innerRef.current.scale.setScalar(def.scale)
    innerRef.current.position.set(
      -center[0] * def.scale,
      -center[1] * def.scale,
      -center[2] * def.scale
    )

    const m = material.uniforms
    m.tPos.value = sim.gpu.getCurrentRenderTarget(sim.pos).texture
    m.uTexSize.value = size
    m.uKind.value = def.kind
    m.uParams.value.set(k[0], k[1], k[2], k[3])
    m.uCenter.value.set(center[0], center[1], center[2])
    m.uSpeedRef.value = def.speedRef
    m.uSize.value = CONFIG.POINT_PX[quality] * gl.getPixelRatio()
    m.uBreath.value = Math.max(0, surgeValue) * CONFIG.BREATH
    m.uColA.value.copy(colours.a)
    m.uColB.value.copy(colours.b)
    m.uColHot.value.copy(colours.hot)
    m.uGain.value =
      CONFIG.GAIN * Math.sqrt(CONFIG.GAIN_REF_COUNT / (size * size)) * (0.85 + treblePower * 0.5)
    m.uOpacity.value = attractorOpacity * s.fade
  })

  return (
    <group ref={outerRef}>
      <group ref={innerRef}>
        <points geometry={geometry} frustumCulled={false} raycast={() => null}>
          <shaderMaterial
            ref={materialRef}
            vertexShader={vertexShader}
            fragmentShader={fragmentShader}
            uniforms={uniforms}
            transparent
            depthWrite={false}
            blending={THREE.AdditiveBlending}
          />
        </points>
      </group>
    </group>
  )
}
