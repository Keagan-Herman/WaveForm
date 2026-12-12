import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { useVisualiserStore, type QualityLevel } from '@/stores/visualiserStore'
import { SIMPLEX_NOISE_3D } from '@/utils/shaders'
import { crownSpawn } from '@/lib/crownSpawn'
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
 * Particle crown: sparks thrown off the orb on every beat, plus a steady trickle from its
 * poles, carried away on a curl-noise wind and pushed outward by the bass.
 *
 * Particles live on the GPU: position and remaining life in one float texture, velocity and
 * lifespan in another, both stepped by fragment shaders each frame. New particles take the
 * next slots of a ring, so spawning is two numbers (where the ring is, how many) rather than
 * a write per particle. The CPU never touches particle data, which is why the pool can be
 * tens of thousands instead of 1,500.
 */

const CONFIG = {
  /** Pool = size squared: 4,096, 16,384 and 65,536 */
  TEXTURE: { Low: 64, Medium: 128, Epic: 256 } satisfies Record<QualityLevel, number>,
  ORB_RADIUS: 1.2,
  /** World size of one spark */
  POINT_SIZE: 0.04,
  /** How far out (world units) a spark has turned fully to the second colour */
  COLOUR_REACH: 6,
}

const SPAWN_UNIFORMS = /* glsl */ `
  uniform float uSeed;
  uniform float uCount;
  uniform float uSpawnStart;
  uniform float uSpawnCount;
  uniform float uBurstCount;
  uniform float uBurstSpeed;
`

/** Same random numbers in both shaders, so a new particle's position and velocity agree */
const SPAWN_GLSL = /* glsl */ `
  ${HASH_GLSL}

  void spawnParticle(vec2 cell, bool burst, out vec3 pos, out vec3 vel, out float life) {
    float r1 = hash12(cell + uSeed);
    float r2 = hash12(cell * 1.71 + uSeed);
    float r3 = hash12(cell * 2.39 + uSeed);
    if (burst) {
      // Random point on the orb, flying straight out
      float theta = r1 * 6.2831853;
      float phi = acos(2.0 * r2 - 1.0);
      vec3 n = vec3(sin(phi) * cos(theta), sin(phi) * sin(theta), cos(phi));
      pos = n * ${CONFIG.ORB_RADIUS.toFixed(2)};
      vel = n * uBurstSpeed;
      life = 1.5 + 2.0 * r3;
    } else {
      // Rising off one of the poles
      float pole = r1 > 0.5 ? 1.0 : -1.0;
      float jx = (r2 - 0.5) * 0.4;
      float jz = (hash12(cell * 3.17 + uSeed) - 0.5) * 0.4;
      pos = vec3(jx * 0.5, pole * ${CONFIG.ORB_RADIUS.toFixed(2)}, jz * 0.5);
      vel = vec3(jx * 0.2, pole * 0.3, jz * 0.2);
      life = 2.0 + 1.5 * r3;
    }
  }

  // This texel's place in the ring, counted from where this frame's new sparks start
  float ringOffset(vec2 cell) {
    float index = cell.y * resolution.x + cell.x;
    return mod(index - uSpawnStart + uCount, uCount);
  }
`

/** Position (xyz) and remaining life (w) */
const positionShader = /* glsl */ `
  ${SPAWN_UNIFORMS}
  uniform float uDt;
  ${SPAWN_GLSL}

  void main() {
    vec2 cell = floor(gl_FragCoord.xy);
    vec2 uv = gl_FragCoord.xy / resolution.xy;
    float slot = ringOffset(cell);
    if (slot < uSpawnCount) {
      vec3 pos; vec3 vel; float life;
      spawnParticle(cell, slot < uBurstCount, pos, vel, life);
      gl_FragColor = vec4(pos, life);
      return;
    }
    vec4 p = texture2D(tPos, uv);
    if (p.w <= 0.0) {
      gl_FragColor = p;
      return;
    }
    vec4 v = texture2D(tVel, uv);
    gl_FragColor = vec4(p.xyz + v.xyz * uDt, p.w - uDt);
  }
`

/** Velocity (xyz) and lifespan (w) */
const velocityShader = /* glsl */ `
  ${SPAWN_UNIFORMS}
  uniform float uFrames;
  uniform float uTime;
  uniform float uMid;
  uniform float uBass;
  ${SPAWN_GLSL}
  ${SIMPLEX_NOISE_3D}

  // Curl of a noise vector potential: a swirling wind with no sources or sinks, so sparks
  // curl like smoke instead of jittering.
  vec3 curlNoise(vec3 p) {
    const float e = 0.1;
    vec3 dx = vec3(e, 0.0, 0.0);
    vec3 dy = vec3(0.0, e, 0.0);
    vec3 dz = vec3(0.0, 0.0, e);
    vec3 o1 = vec3(31.4, 0.0, 0.0);
    vec3 o2 = vec3(0.0, 47.9, 0.0);
    // Potential (a, b, c) = (snoise(p), snoise(p + o1), snoise(p + o2))
    float dcdy = snoise(p + o2 + dy) - snoise(p + o2 - dy);
    float dbdz = snoise(p + o1 + dz) - snoise(p + o1 - dz);
    float dadz = snoise(p + dz) - snoise(p - dz);
    float dcdx = snoise(p + o2 + dx) - snoise(p + o2 - dx);
    float dbdx = snoise(p + o1 + dx) - snoise(p + o1 - dx);
    float dady = snoise(p + dy) - snoise(p - dy);
    return vec3(dcdy - dbdz, dadz - dcdx, dbdx - dady) / (2.0 * e);
  }

  void main() {
    vec2 cell = floor(gl_FragCoord.xy);
    vec2 uv = gl_FragCoord.xy / resolution.xy;
    float slot = ringOffset(cell);
    if (slot < uSpawnCount) {
      vec3 pos; vec3 vel; float life;
      spawnParticle(cell, slot < uBurstCount, pos, vel, life);
      gl_FragColor = vec4(vel, life);
      return;
    }
    vec4 v = texture2D(tVel, uv);
    vec4 p = texture2D(tPos, uv);
    if (p.w <= 0.0) {
      gl_FragColor = v;
      return;
    }
    // The original tuning was per 60 fps frame; uFrames is this frame in those units
    vec3 wind = curlNoise(p.xyz * 0.9 + vec3(0.0, uTime * 0.15, 0.0));
    wind /= max(1.0, length(wind));
    float noiseScale = 0.015 + uMid * 0.025;
    float dist = length(p.xyz) + 0.001;
    vec3 push = (p.xyz / dist) * (uBass * 0.008);
    vec3 vel = v.xyz + (wind * noiseScale + push) * uFrames;
    vel *= pow(0.97, uFrames);
    gl_FragColor = vec4(vel, v.w);
  }
`

const vertexShader = /* glsl */ `
  uniform sampler2D tPos;
  uniform sampler2D tVel;
  uniform float uPointSize;
  uniform vec3 uColA;
  uniform vec3 uColB;
  uniform float uBrightness;
  uniform float uMid;
  uniform float uReach;
  varying vec3 vColor;

  void main() {
    vec4 p = texture2D(tPos, position.xy);
    if (p.w <= 0.0) {
      // Dead: outside the clip volume, so nothing is drawn
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      vColor = vec3(0.0);
      return;
    }
    float lifespan = max(texture2D(tVel, position.xy).w, 0.001);

    // Near the orb takes the first colour, far out the second; treble brightens the crown,
    // mids warm the reds, and the last fifth of a spark's life fades out
    vec3 c = mix(uColA, uColB, min(1.0, length(p.xyz) / uReach)) * uBrightness;
    c.r = min(1.0, c.r + uMid * 0.12);
    c *= min(1.0, (p.w / lifespan) / 0.2);
    vColor = c;

    // Points always face the camera, so sparks no longer vanish edge on as it orbits
    vec4 mv = modelViewMatrix * vec4(p.xyz, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = uPointSize / -mv.z;
  }
`

const fragmentShader = /* glsl */ `
  uniform float uGain;
  varying vec3 vColor;

  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d2 = dot(c, c);
    if (d2 > 0.25) discard;
    gl_FragColor = vec4(vColor * uGain, 1.0 - d2 * 4.0);
  }
`

interface Sim {
  gpu: GPUComputationRenderer
  pos: Variable
  vel: Variable
}

function createSim(renderer: THREE.WebGLRenderer, size: number): Sim | null {
  const gpu = new GPUComputationRenderer(size, size, renderer)
  gpu.setDataType(computeDataType(renderer))
  // All zeros: every particle starts dead
  const pos = gpu.addVariable(
    'tPos',
    positionShader,
    startTexture(size, () => {})
  )
  const vel = gpu.addVariable(
    'tVel',
    velocityShader,
    startTexture(size, () => {})
  )
  gpu.setVariableDependencies(pos, [pos, vel])
  gpu.setVariableDependencies(vel, [pos, vel])

  const spawnUniforms = () => ({
    uSeed: { value: 0 },
    uCount: { value: size * size },
    uSpawnStart: { value: 0 },
    uSpawnCount: { value: 0 },
    uBurstCount: { value: 0 },
    uBurstSpeed: { value: 0 },
  })
  Object.assign(pos.material.uniforms, spawnUniforms(), { uDt: { value: 0 } })
  Object.assign(vel.material.uniforms, spawnUniforms(), {
    uFrames: { value: 0 },
    uTime: { value: 0 },
    uMid: { value: 0 },
    uBass: { value: 0 },
  })

  const error = gpu.init()
  if (error) {
    console.warn('[ParticleCrown] GPU particles unavailable:', error)
    gpu.dispose()
    return null
  }
  return { gpu, pos, vel }
}

export function ParticleCrown({ accent }: { accent: AlbumColour }) {
  const gl = useThree(state => state.gl)
  const camera = useThree(state => state.camera)
  const viewport = useThree(state => state.size)
  const quality = useVisualiserStore(state => state.quality)
  const size = CONFIG.TEXTURE[quality]

  const simRef = useRef<Sim | null>(null)
  const materialRef = useRef<THREE.ShaderMaterial>(null)
  const ring = useRef({ head: 0, wasBeat: false })

  useEffect(() => {
    const sim = createSim(gl, size)
    simRef.current = sim
    ring.current.head = 0
    return () => {
      simRef.current = null
      sim?.gpu.dispose()
    }
  }, [gl, size])

  const geometry = useMemo(() => particleGeometry(size), [size])
  useEffect(() => () => geometry.dispose(), [geometry])

  const uniforms = useMemo(
    () => ({
      tPos: { value: null as THREE.Texture | null },
      tVel: { value: null as THREE.Texture | null },
      uPointSize: { value: 1 },
      uColA: { value: new THREE.Color() },
      uColB: { value: new THREE.Color() },
      uBrightness: { value: 1 },
      uMid: { value: 0 },
      uReach: { value: CONFIG.COLOUR_REACH },
      uGain: { value: 1 },
    }),
    []
  )
  const colours = useMemo(
    () => ({
      a: new THREE.Color(accent.palette.primary),
      b: new THREE.Color(accent.palette.secondary),
    }),
    [accent.palette.primary, accent.palette.secondary]
  )

  useFrame(({ clock }, delta) => {
    const sim = simRef.current
    const material = materialRef.current
    if (!sim || !material) return
    const { beat, beatConfidence, bassPower, midPower, treblePower, particlesOpacity } =
      useVisualiserStore.getState()
    if (particlesOpacity <= 0) return
    const dt = Math.min(delta, 0.05)

    const r = ring.current
    const pool = size * size
    const plan = crownSpawn({
      pool,
      quality,
      beatStarted: beat && !r.wasBeat,
      beatConfidence,
      bassPower,
      random: Math.random,
    })
    r.wasBeat = beat

    for (const v of [sim.pos, sim.vel]) {
      const u = v.material.uniforms
      u.uSeed.value = (clock.elapsedTime * 7.31) % 1000
      u.uSpawnStart.value = r.head
      u.uSpawnCount.value = plan.total
      u.uBurstCount.value = plan.burst
      u.uBurstSpeed.value = plan.burstSpeed
    }
    sim.pos.material.uniforms.uDt.value = dt
    const vu = sim.vel.material.uniforms
    vu.uFrames.value = dt * 60
    vu.uTime.value = clock.elapsedTime
    vu.uMid.value = midPower
    vu.uBass.value = bassPower
    sim.gpu.compute()
    r.head = (r.head + plan.total) % pool

    const fov = (camera as THREE.PerspectiveCamera).fov ?? 60
    const pixelsPerUnit =
      (viewport.height / 2 / Math.tan(THREE.MathUtils.degToRad(fov) / 2)) * gl.getPixelRatio()

    const m = material.uniforms
    m.tPos.value = sim.gpu.getCurrentRenderTarget(sim.pos).texture
    m.tVel.value = sim.gpu.getCurrentRenderTarget(sim.vel).texture
    m.uPointSize.value = CONFIG.POINT_SIZE * pixelsPerUnit
    m.uColA.value.copy(colours.a)
    m.uColB.value.copy(colours.b)
    m.uBrightness.value = (0.6 + treblePower * 1.4) * particlesOpacity
    m.uMid.value = midPower
    m.uGain.value = plan.lightPerParticle
  })

  return (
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
  )
}
