import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { useReducedMotion } from 'framer-motion'
import * as THREE from 'three'
import { useVisualiserStore, type QualityLevel } from '@/stores/visualiserStore'
import { usePlayerStore } from '@/stores/playerStore'
import type { AlbumColour } from '@/hooks/useAlbumColour'
import { SONG_SLOTS, songRecordFor } from '@/lib/songRecord'
import { createTreeGrower, growUpTo, type TreeGrower, type TreeLimits } from '@/lib/treeGrowth'
import { sampleSong } from './build/sampleSong'

/**
 * Tree: a tree that grows through the song. The trunk rises at the start, every beat forks a
 * branch, loud passages grow faster, and treble opens blossoms, so each song ends as its own
 * tree. It finishes at the end of whatever is playing: a 30 second preview grows a whole tree
 * quickly, a full song grows it slowly.
 *
 * Growth is worked out on the CPU a slot at a time (lib/treeGrowth.ts) and written once into
 * instance buffers; each piece carries its birth point in the song, and the shaders grow it in
 * as playback passes that point. Skipping back hides what grows later; skipping ahead grows the
 * skipped part from the track's own seed. When the track changes, the finished tree fades out
 * while the new one starts.
 */

const CONFIG = {
  LIMITS: {
    Low: { segments: 700, blossoms: 900 },
    Medium: { segments: 1600, blossoms: 2400 },
    Epic: { segments: 3000, blossoms: 5000 },
  } satisfies Record<QualityLevel, TreeLimits>,
  /** Sides on each branch */
  RADIAL_SEGMENTS: { Low: 5, Medium: 6, Epic: 8 } satisfies Record<QualityLevel, number>,
  /** How long a new piece takes to grow in, and to lose its glow, in slots of the song */
  GROW_SLOTS: 2.5,
  FRESH_SLOTS: 14,
  /** Blossom size in CSS pixels, at the tree's starting scale and the camera's distance */
  BLOSSOM_PX: 7,
  /** World space the grown tree is fitted into, and where its base sits */
  FIT_HEIGHT: 7,
  FIT_WIDTH: 9.5,
  /** The tree is never shown larger than if it were this tall, so the first shoots aren't huge */
  MIN_FIT_SIZE: 3,
  BASE_Y: -3.9,
  /** How fast the framing follows the growing tree, per second */
  FIT_RATE: 1.5,
  /** Turntable spin, radians per second */
  SPIN: 0.12,
  SPIN_REDUCED: 0.03,
  /** Seconds the old tree takes to fade when the track changes */
  FADE_OUT_S: 2,
  FADE_IN_S: 1,
}

/** Growers kept for this session, so leaving the mode and coming back keeps the tree. */
const growers = new Map<string, TreeGrower>()
const KEEP_GROWERS = 4

function growerFor(trackId: string | number, quality: QualityLevel): TreeGrower {
  const key = `${trackId}|${quality}`
  const found = growers.get(key)
  if (found) return found
  const grower = createTreeGrower(songRecordFor(trackId).seed, CONFIG.LIMITS[quality])
  growers.set(key, grower)
  while (growers.size > KEEP_GROWERS) {
    const oldest = growers.keys().next().value
    if (oldest === undefined) break
    growers.delete(oldest)
  }
  return grower
}

const branchVertex = /* glsl */ `
  attribute float aBirth;
  attribute float aDepth;
  uniform float uProgress;
  uniform float uGrow;
  uniform float uFresh;
  varying vec3 vNormal;
  varying vec3 vView;
  varying float vFresh;
  varying float vDepth;

  void main() {
    float g = clamp((uProgress - aBirth) / uGrow, 0.0, 1.0);
    g = g * g * (3.0 - 2.0 * g);
    // Unborn pieces collapse to nothing; new ones grow out along their length
    vec3 p = position;
    p.y *= g;
    p.xz *= g;
    mat4 mvi = modelViewMatrix * instanceMatrix;
    vec4 mv = mvi * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    vNormal = normalize(mat3(mvi) * normal);
    vView = -mv.xyz;
    vFresh = 1.0 - clamp((uProgress - aBirth) / uFresh, 0.0, 1.0);
    vDepth = aDepth;
  }
`

const branchFragment = /* glsl */ `
  uniform vec3 uBark;
  uniform vec3 uTip;
  uniform vec3 uHot;
  uniform float uPulse;
  uniform float uOpacity;
  varying vec3 vNormal;
  varying vec3 vView;
  varying float vFresh;
  varying float vDepth;

  void main() {
    vec3 n = normalize(vNormal);
    vec3 v = normalize(vView);
    vec3 l = normalize(vec3(0.4, 0.8, 0.5));
    float diffuse = 0.3 + 0.7 * max(dot(n, l), 0.0);
    float rim = pow(1.0 - abs(dot(n, v)), 2.5);
    vec3 base = mix(uBark, uTip, clamp(vDepth / 7.0, 0.0, 1.0));
    vec3 colour = base * diffuse + uTip * rim * 0.5 + uHot * vFresh * vFresh * (0.7 + uPulse);
    gl_FragColor = vec4(colour, uOpacity);
  }
`

const blossomVertex = /* glsl */ `
  attribute float aBirth;
  attribute float aSize;
  attribute float aTone;
  uniform float uProgress;
  uniform float uGrow;
  uniform float uPx;
  uniform float uTreble;
  uniform float uTime;
  varying float vTone;
  varying float vAlpha;

  void main() {
    float g = clamp((uProgress - aBirth) / uGrow, 0.0, 1.0);
    vec3 p = position;
    // A slight sway so the finished tree is never quite still
    p.x += sin(uTime * 1.3 + position.y * 2.0 + position.z) * 0.025 * g;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = uPx * aSize * g * (1.0 + uTreble * 0.6) * (8.0 / max(0.1, -mv.z));
    vTone = aTone;
    vAlpha = g;
  }
`

const blossomFragment = /* glsl */ `
  uniform vec3 uColA;
  uniform vec3 uColB;
  uniform float uOpacity;
  varying float vTone;
  varying float vAlpha;

  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    float a = smoothstep(0.5, 0.0, d);
    vec3 colour = mix(mix(uColA, uColB, vTone), vec3(1.0), a * a * 0.5);
    gl_FragColor = vec4(colour, a * vAlpha * uOpacity);
  }
`

interface Colours {
  bark: THREE.Color
  tip: THREE.Color
  hot: THREE.Color
  blossomA: THREE.Color
  blossomB: THREE.Color
}

const UP = new THREE.Vector3(0, 1, 0)

interface TreeMeshProps {
  trackId: string | number
  grower: TreeGrower
  leaving: boolean
  colours: Colours
  quality: QualityLevel
  reducedMotion: boolean
  onGone: () => void
}

function TreeMesh({
  trackId,
  grower,
  leaving,
  colours,
  quality,
  reducedMotion,
  onGone,
}: TreeMeshProps) {
  const gl = useThree(state => state.gl)
  const b = grower.buffers
  const groupRef = useRef<THREE.Group>(null)
  const spinRef = useRef<THREE.Group>(null)
  const live = useRef({
    written: 0,
    blossomsWritten: 0,
    progress: 0,
    fade: 0,
    scale: 0,
    offsetX: 0,
    offsetZ: 0,
    gone: false,
  })

  const branchUniforms = useMemo(
    () => ({
      uProgress: { value: 0 },
      uGrow: { value: CONFIG.GROW_SLOTS / SONG_SLOTS },
      uFresh: { value: CONFIG.FRESH_SLOTS / SONG_SLOTS },
      uBark: { value: new THREE.Color() },
      uTip: { value: new THREE.Color() },
      uHot: { value: new THREE.Color() },
      uPulse: { value: 0 },
      uOpacity: { value: 0 },
    }),
    []
  )
  const blossomUniforms = useMemo(
    () => ({
      uProgress: { value: 0 },
      uGrow: { value: (CONFIG.GROW_SLOTS * 2) / SONG_SLOTS },
      uPx: { value: 1 },
      uTreble: { value: 0 },
      uTime: { value: 0 },
      uColA: { value: new THREE.Color() },
      uColB: { value: new THREE.Color() },
      uOpacity: { value: 0 },
    }),
    []
  )

  const branches = useMemo(() => {
    const geometry = new THREE.CylinderGeometry(0.75, 1, 1, CONFIG.RADIAL_SEGMENTS[quality], 1)
    geometry.translate(0, 0.5, 0)
    geometry.setAttribute('aBirth', new THREE.InstancedBufferAttribute(b.segBirth, 1))
    geometry.setAttribute('aDepth', new THREE.InstancedBufferAttribute(b.segDepth, 1))
    const material = new THREE.ShaderMaterial({
      vertexShader: branchVertex,
      fragmentShader: branchFragment,
      uniforms: branchUniforms,
      transparent: true,
    })
    const mesh = new THREE.InstancedMesh(geometry, material, b.limits.segments)
    mesh.count = 0
    mesh.frustumCulled = false
    mesh.raycast = () => {}
    return mesh
  }, [b, quality, branchUniforms])

  const blossoms = useMemo(() => {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(b.blossomPos, 3))
    geometry.setAttribute('aBirth', new THREE.BufferAttribute(b.blossomBirth, 1))
    geometry.setAttribute('aSize', new THREE.BufferAttribute(b.blossomSize, 1))
    geometry.setAttribute('aTone', new THREE.BufferAttribute(b.blossomTone, 1))
    geometry.setDrawRange(0, 0)
    const material = new THREE.ShaderMaterial({
      vertexShader: blossomVertex,
      fragmentShader: blossomFragment,
      uniforms: blossomUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
    const points = new THREE.Points(geometry, material)
    points.frustumCulled = false
    points.raycast = () => {}
    return points
  }, [b, blossomUniforms])

  // A fresh mesh starts empty, so everything grown so far is written on its first frame
  useEffect(() => {
    live.current.written = 0
    live.current.blossomsWritten = 0
    return () => {
      branches.geometry.dispose()
      ;(branches.material as THREE.Material).dispose()
      branches.dispose()
    }
  }, [branches])
  useEffect(() => {
    live.current.blossomsWritten = 0
    return () => {
      blossoms.geometry.dispose()
      ;(blossoms.material as THREE.Material).dispose()
    }
  }, [blossoms])

  const scratch = useMemo(
    () => ({
      matrix: new THREE.Matrix4(),
      position: new THREE.Vector3(),
      dir: new THREE.Vector3(),
      quaternion: new THREE.Quaternion(),
      scale: new THREE.Vector3(),
    }),
    []
  )

  useFrame(({ clock }, delta) => {
    const s = live.current
    const group = groupRef.current
    const spin = spinRef.current
    if (!group || !spin || s.gone) return
    const dt = Math.min(Math.max(delta, 0), 0.1)
    const { songTreeOpacity, treblePower, beat, beatConfidence } = useVisualiserStore.getState()

    if (!leaving) {
      const sample = sampleSong(trackId)
      if (sample) {
        const ended = sample.progress >= 0.9999
        growUpTo(
          grower,
          sample.record,
          ended ? SONG_SLOTS : Math.floor(sample.progress * SONG_SLOTS)
        )
        // At the very end, show the last slot's growth in full rather than leave it unborn
        s.progress = ended ? 2 : sample.progress
      }
      s.fade = Math.min(1, s.fade + dt / CONFIG.FADE_IN_S)
    } else {
      s.fade = Math.max(0, s.fade - dt / CONFIG.FADE_OUT_S)
      if (s.fade === 0) {
        s.gone = true
        onGone()
        return
      }
    }

    // Write anything grown since last frame into the instance buffers
    if (b.segCount > s.written) {
      const m = scratch
      for (let i = s.written; i < b.segCount; i++) {
        m.position.set(b.segStart[i * 3], b.segStart[i * 3 + 1], b.segStart[i * 3 + 2])
        m.dir.set(b.segDir[i * 3], b.segDir[i * 3 + 1], b.segDir[i * 3 + 2])
        m.quaternion.setFromUnitVectors(UP, m.dir)
        m.scale.set(b.segRadius[i], b.segLength[i], b.segRadius[i])
        m.matrix.compose(m.position, m.quaternion, m.scale)
        branches.setMatrixAt(i, m.matrix)
      }
      const im = branches.instanceMatrix
      im.clearUpdateRanges()
      im.addUpdateRange(s.written * 16, (b.segCount - s.written) * 16)
      im.needsUpdate = true
      for (const name of ['aBirth', 'aDepth']) {
        const attr = branches.geometry.getAttribute(name) as THREE.InstancedBufferAttribute
        attr.clearUpdateRanges()
        attr.addUpdateRange(s.written, b.segCount - s.written)
        attr.needsUpdate = true
      }
      branches.count = b.segCount
      s.written = b.segCount
    }
    if (b.blossomCount > s.blossomsWritten) {
      const from = s.blossomsWritten
      const n = b.blossomCount - from
      for (const name of ['position', 'aBirth', 'aSize', 'aTone']) {
        const attr = blossoms.geometry.getAttribute(name) as THREE.BufferAttribute
        attr.clearUpdateRanges()
        attr.addUpdateRange(from * attr.itemSize, n * attr.itemSize)
        attr.needsUpdate = true
      }
      blossoms.geometry.setDrawRange(0, b.blossomCount)
      s.blossomsWritten = b.blossomCount
    }

    // Fit the tree as it grows: early shoots are shown close, the full tree pulls back
    const height = Math.max(CONFIG.MIN_FIT_SIZE, b.max[1] - b.min[1])
    const width = Math.max(CONFIG.MIN_FIT_SIZE, b.max[0] - b.min[0], b.max[2] - b.min[2])
    const targetScale = Math.min(CONFIG.FIT_HEIGHT / height, CONFIG.FIT_WIDTH / width)
    const follow = s.scale === 0 ? 1 : 1 - Math.exp(-CONFIG.FIT_RATE * dt)
    s.scale += (targetScale - s.scale) * follow
    s.offsetX += (-(b.min[0] + b.max[0]) / 2 - s.offsetX) * follow
    s.offsetZ += (-(b.min[2] + b.max[2]) / 2 - s.offsetZ) * follow
    group.scale.setScalar(s.scale)
    group.position.set(0, CONFIG.BASE_Y - b.min[1] * s.scale, 0)
    spin.position.set(s.offsetX, 0, s.offsetZ)
    group.rotation.y += dt * (reducedMotion ? CONFIG.SPIN_REDUCED : CONFIG.SPIN)

    const opacity = songTreeOpacity * s.fade
    const pulse = beat && !reducedMotion ? 0.6 * (0.5 + 0.5 * beatConfidence) : 0
    const bu = branchUniforms
    bu.uProgress.value = s.progress
    bu.uPulse.value = bu.uPulse.value + (pulse - bu.uPulse.value) * Math.min(1, dt * 12)
    bu.uOpacity.value = opacity
    bu.uBark.value.copy(colours.bark)
    bu.uTip.value.copy(colours.tip)
    bu.uHot.value.copy(colours.hot)
    // Fully opaque branches write depth, so blossoms behind them are hidden properly
    ;(branches.material as THREE.Material).depthWrite = opacity > 0.98

    const fu = blossomUniforms
    fu.uProgress.value = s.progress
    fu.uPx.value = CONFIG.BLOSSOM_PX * gl.getPixelRatio() * s.scale
    fu.uTreble.value = reducedMotion ? 0 : treblePower
    fu.uTime.value = reducedMotion ? 0 : clock.elapsedTime
    fu.uColA.value.copy(colours.blossomA)
    fu.uColB.value.copy(colours.blossomB)
    fu.uOpacity.value = opacity
  })

  return (
    <group ref={groupRef}>
      <group ref={spinRef}>
        <primitive object={branches} />
        <primitive object={blossoms} />
      </group>
    </group>
  )
}

interface TreeEntry {
  key: string
  trackId: string | number
  grower: TreeGrower
  leaving: boolean
}

export function SongTree({ accent }: { accent: AlbumColour }) {
  const quality = useVisualiserStore(state => state.quality)
  const trackId = usePlayerStore(state => state.currentTrack?.id ?? null)
  const reducedMotion = useReducedMotion() ?? false
  const [trees, setTrees] = useState<TreeEntry[]>([])

  // The current track's tree, plus the last one while it fades out
  useEffect(() => {
    setTrees(previous => {
      const key = trackId === null ? '' : `${trackId}|${quality}`
      if (previous.some(t => t.key === key && !t.leaving)) return previous
      const kept = previous
        .filter(t => t.key !== key)
        .slice(0, 1)
        .map(t => ({ ...t, leaving: true }))
      if (trackId === null) return kept
      return [{ key, trackId, grower: growerFor(trackId, quality), leaving: false }, ...kept]
    })
  }, [trackId, quality])

  const colours = useMemo<Colours>(() => {
    const a = new THREE.Color(accent.swatches[0] ?? accent.hex)
    const b = new THREE.Color(accent.swatches[1] ?? accent.swatches[0] ?? accent.hex)
    const c = new THREE.Color(accent.swatches[2] ?? accent.palette.accent)
    return {
      bark: b.clone().multiplyScalar(0.3),
      tip: a.clone(),
      hot: a.clone().lerp(new THREE.Color(1, 1, 1), 0.6),
      blossomA: a.clone().lerp(new THREE.Color(1, 1, 1), 0.2),
      blossomB: c,
    }
  }, [accent.swatches, accent.hex, accent.palette.accent])

  return (
    <>
      {trees.map(tree => (
        <TreeMesh
          key={tree.key}
          trackId={tree.trackId}
          grower={tree.grower}
          leaving={tree.leaving}
          colours={colours}
          quality={quality}
          reducedMotion={reducedMotion}
          onGone={() =>
            setTrees(previous => previous.filter(t => !(t.key === tree.key && t.leaving)))
          }
        />
      ))}
    </>
  )
}
