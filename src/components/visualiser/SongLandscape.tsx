import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { useReducedMotion } from 'framer-motion'
import * as THREE from 'three'
import { useVisualiserStore, type QualityLevel } from '@/stores/visualiserStore'
import { usePlayerStore } from '@/stores/playerStore'
import type { AlbumColour } from '@/hooks/useAlbumColour'
import { SONG_SLOTS, SPECTRUM_BANDS, slotAt, type SongRecord } from '@/lib/songRecord'
import { createLandscapeMap, syncLandscape, type LandscapeMap } from '@/lib/songLandscape'
import { sampleSong } from './build/sampleSong'

/**
 * Landscape: the song lays down a mountain range as it plays. Time runs left to right, and each
 * column's ridges are that moment's spectrum, bass at the back as the high peaks and treble at
 * the front as foothills. The view starts close on the playhead and pulls back over the song,
 * so the whole range is in view by the end, whatever the track's length.
 *
 * The heights live in a small byte texture (one texel per slot and band) that the vertex shader
 * samples with filtering, so the mesh can be much finer than the data. Skipping back hides the
 * range past the playhead; skipping ahead fills the skipped part from the track's own seed.
 */

const CONFIG = {
  /** Mesh columns and rows; the texture is filtered between its texels */
  SEGMENTS: {
    Low: [240, 48],
    Medium: [480, 72],
    Epic: [720, 96],
  } satisfies Record<QualityLevel, [number, number]>,
  /** World size: width is the whole song, depth runs from bass (back) to treble (front) */
  WIDTH: 16,
  DEPTH: 6,
  HEIGHT: 2.6,
  /** Fine ridges added on top of the spectrum, as a share of height */
  DETAIL: 0.28,
  /** Slots over which the ground rises behind the playhead */
  RISE_SLOTS: 2,
  /** Zoom at the start of the song, and where the range sits */
  START_ZOOM: 2.1,
  POSITION: [0, -1.6, -2] as [number, number, number],
  TILT: 0.42,
  /** Gentle sway so the finished range never sits quite still, radians and per second */
  SWAY: 0.08,
  SWAY_RATE: 0.12,
  FADE_IN_S: 1,
}

/** Height maps kept per recording, so leaving the mode and coming back keeps the range */
const maps = new WeakMap<SongRecord, LandscapeMap>()
function mapFor(record: SongRecord): LandscapeMap {
  let map = maps.get(record)
  if (!map) {
    map = createLandscapeMap()
    maps.set(record, map)
  }
  return map
}

const vertexShader = /* glsl */ `
  uniform sampler2D tHeights;
  uniform float uProgress;
  uniform float uRise;
  uniform float uHeight;
  uniform float uDetail;
  uniform float uSeed;
  varying float vHeight;
  varying float vT;
  varying float vBand;
  varying vec3 vWorld;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7)) + uSeed) * 43758.5453);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }
  float ridges(vec2 p) {
    float sum = 0.0;
    float amp = 0.5;
    for (int i = 0; i < 4; i++) {
      sum += amp * (1.0 - abs(noise(p) * 2.0 - 1.0));
      p *= 2.03;
      amp *= 0.5;
    }
    return sum;
  }

  void main() {
    // uv.x is time through the song, uv.y is the band (0 = bass, at the back)
    float level = texture2D(tHeights, vec2(uv.x, uv.y)).r;
    // Keep the edges low so the range sits on a plain
    float edge = smoothstep(0.0, 0.08, uv.y) * smoothstep(1.0, 0.85, uv.y);
    float rise = clamp((uProgress - uv.x) / uRise, 0.0, 1.0);
    float detail = ridges(uv * vec2(60.0, 9.0)) * uDetail;
    float h = level * (1.0 + detail) * edge * rise * rise;
    vec3 p = position;
    p.z += h * uHeight;
    vHeight = h;
    vT = uv.x;
    vBand = uv.y;
    vec4 world = modelMatrix * vec4(p, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`

const fragmentShader = /* glsl */ `
  uniform float uProgress;
  uniform vec3 uLow;
  uniform vec3 uMid;
  uniform vec3 uPeak;
  uniform vec3 uPen;
  uniform float uPulse;
  uniform float uOpacity;
  uniform float uSlot;
  varying float vHeight;
  varying float vT;
  varying float vBand;
  varying vec3 vWorld;

  void main() {
    // Nothing past the playhead yet
    if (vT > uProgress + uSlot * 0.25) discard;

    vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
    vec3 l = normalize(vec3(-0.4, 0.8, 0.45));
    float diffuse = 0.35 + 0.65 * max(dot(n, l), 0.0);

    vec3 colour = mix(uLow, uMid, smoothstep(0.0, 0.45, vHeight));
    colour = mix(colour, uPeak, smoothstep(0.55, 1.0, vHeight));
    colour *= diffuse;

    // Contour lines, as on a map
    float c = fract(vHeight * 9.0);
    float line = 1.0 - smoothstep(0.0, 0.06, min(c, 1.0 - c));
    colour += uMid * line * 0.35 * smoothstep(0.02, 0.1, vHeight);

    // The playhead's edge glows, brighter on a beat
    float pen = exp(-abs(uProgress - vT) / max(uSlot, 1e-4));
    colour += uPen * pen * (0.6 + uPulse);

    // Fade the plain into the distance at the back and the edges
    float fade = smoothstep(0.0, 0.12, vBand) * smoothstep(1.0, 0.9, vBand);
    gl_FragColor = vec4(colour, uOpacity * mix(0.35, 1.0, fade));
  }
`

export function SongLandscape({ accent }: { accent: AlbumColour }) {
  const quality = useVisualiserStore(state => state.quality)
  const trackId = usePlayerStore(state => state.currentTrack?.id ?? null)
  const reducedMotion = useReducedMotion() ?? false
  const groupRef = useRef<THREE.Group>(null)
  const live = useRef({ record: null as SongRecord | null, fade: 0, progress: 0, pulse: 0 })

  const [columns, rows] = CONFIG.SEGMENTS[quality]
  const geometry = useMemo(() => {
    const g = new THREE.PlaneGeometry(CONFIG.WIDTH, CONFIG.DEPTH, columns, rows)
    // Plane uv.y runs bottom to top; flip so the bass band (row 0) is at the back
    const uv = g.getAttribute('uv') as THREE.BufferAttribute
    for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i))
    return g
  }, [columns, rows])
  useEffect(() => () => geometry.dispose(), [geometry])

  const texture = useMemo(() => {
    const t = new THREE.DataTexture(
      new Uint8Array(SONG_SLOTS * SPECTRUM_BANDS),
      SONG_SLOTS,
      SPECTRUM_BANDS,
      THREE.RedFormat,
      THREE.UnsignedByteType
    )
    t.magFilter = THREE.LinearFilter
    t.minFilter = THREE.LinearFilter
    t.wrapS = THREE.ClampToEdgeWrapping
    t.wrapT = THREE.ClampToEdgeWrapping
    t.unpackAlignment = 1
    t.needsUpdate = true
    return t
  }, [])
  useEffect(() => () => texture.dispose(), [texture])

  const uniforms = useMemo(
    () => ({
      tHeights: { value: texture },
      uProgress: { value: 0 },
      uRise: { value: CONFIG.RISE_SLOTS / SONG_SLOTS },
      uHeight: { value: CONFIG.HEIGHT },
      uDetail: { value: CONFIG.DETAIL },
      uSeed: { value: 0 },
      uSlot: { value: 1 / SONG_SLOTS },
      uLow: { value: new THREE.Color() },
      uMid: { value: new THREE.Color() },
      uPeak: { value: new THREE.Color() },
      uPen: { value: new THREE.Color() },
      uPulse: { value: 0 },
      uOpacity: { value: 0 },
    }),
    [texture]
  )

  const colours = useMemo(() => {
    const a = new THREE.Color(accent.swatches[0] ?? accent.hex)
    const b = new THREE.Color(accent.swatches[1] ?? accent.swatches[0] ?? accent.hex)
    return {
      low: b.clone().multiplyScalar(0.18),
      mid: a.clone(),
      peak: a.clone().lerp(new THREE.Color(1, 1, 1), 0.75),
      pen: a.clone().lerp(new THREE.Color(1, 1, 1), 0.4),
    }
  }, [accent.swatches, accent.hex])

  useFrame(({ clock }, delta) => {
    const group = groupRef.current
    if (!group) return
    const dt = Math.min(Math.max(delta, 0), 0.1)
    const s = live.current
    const { songLandscapeOpacity, beat, beatConfidence } = useVisualiserStore.getState()

    const sample = sampleSong(trackId)
    if (sample) {
      if (s.record !== sample.record) {
        // A new track starts a new range on a blank plain
        s.record = sample.record
        s.fade = 0
        uniforms.uSeed.value = (sample.record.seed % 1000) / 10
        const map = mapFor(sample.record)
        texture.image.data = map.heights
        texture.needsUpdate = true
      }
      const ended = sample.progress >= 0.9999
      s.progress = ended ? 1 + 2 / SONG_SLOTS : sample.progress
      const map = mapFor(sample.record)
      if (syncLandscape(sample.record, map, slotAt(sample.progress))) texture.needsUpdate = true
    }
    s.fade = Math.min(1, s.fade + dt / CONFIG.FADE_IN_S)

    // Close on the playhead at first, the whole range by the end
    const p = Math.min(1, s.progress)
    const ease = p * p * (3 - 2 * p)
    const zoom = CONFIG.START_ZOOM + (1 - CONFIG.START_ZOOM) * ease
    const penX = (p - 0.5) * CONFIG.WIDTH
    const focusX = penX * (1 - ease)
    group.scale.setScalar(zoom)
    group.position.set(CONFIG.POSITION[0] - focusX * zoom, CONFIG.POSITION[1], CONFIG.POSITION[2])
    group.rotation.set(
      -Math.PI / 2 + CONFIG.TILT,
      0,
      reducedMotion ? 0 : Math.sin(clock.elapsedTime * CONFIG.SWAY_RATE) * CONFIG.SWAY
    )

    const target = beat && !reducedMotion ? 0.8 * (0.5 + 0.5 * beatConfidence) : 0
    s.pulse += (target - s.pulse) * Math.min(1, dt * (target > s.pulse ? 30 : 6))

    const u = uniforms
    u.uProgress.value = s.progress
    u.uPulse.value = s.pulse
    u.uOpacity.value = songLandscapeOpacity * s.fade
    u.uLow.value.copy(colours.low)
    u.uMid.value.copy(colours.mid)
    u.uPeak.value.copy(colours.peak)
    u.uPen.value.copy(colours.pen)
  })

  return (
    <group ref={groupRef}>
      <mesh geometry={geometry} frustumCulled={false} raycast={() => null}>
        <shaderMaterial
          vertexShader={vertexShader}
          fragmentShader={fragmentShader}
          uniforms={uniforms}
          transparent
          side={THREE.DoubleSide}
        />
      </mesh>
    </group>
  )
}
