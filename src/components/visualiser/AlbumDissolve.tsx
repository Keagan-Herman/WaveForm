import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { useVisualiserStore, type QualityLevel } from '@/stores/visualiserStore'
import { usePlayerStore } from '@/stores/playerStore'
import { createSpring, stepSpring } from '@/lib/spring'
import { SIMPLEX_NOISE_3D } from '@/utils/shaders'
import { getTrackCover, isDeezerTrack, type Track } from '@/types/track'
import type { AlbumColour } from '@/hooks/useAlbumColour'
import { HISTORY_GLSL, advanceHistory, historyUniforms } from './spectrumHistoryTexture'

/**
 * Album art dissolve: the playing track's cover, rebuilt from tens of thousands of points.
 *
 * Each point takes its colour from one spot on the cover. Kicks ripple out from the centre
 * (the ripple at each point is the bass from a moment ago, older the further out), every beat
 * throws the points apart on a noise field and a spring pulls them back, and when the track
 * changes the old cover blows apart and settles as the new one, each point switching colour
 * at its own moment.
 *
 * Everything per point happens in the vertex shader; the CPU only moves a few uniforms.
 */

const CONFIG = {
  GRID: { Low: 96, Medium: 160, Epic: 256 } satisfies Record<QualityLevel, number>,
  /** World size of the cover */
  SIZE: 9,
  /** Seconds the old cover takes to dissolve into the new one */
  MORPH_S: 1.6,
  /** How far the bass ripple lifts points toward you, in world units */
  RIPPLE_HEIGHT: 1.2,
  /** History rows from the centre to the edge of the cover */
  RIPPLE_ROWS: 40,
  /** Beat throw: spring that pulls points back, and the kick it gets on a beat */
  SCATTER_STIFFNESS: 40,
  SCATTER_DAMPING: 9,
  SCATTER_KICK: 6,
  /** Point size as a share of the gap between points; above 1 they overlap into a solid image */
  POINT_FILL: 1.7,
}

const vertexShader = /* glsl */ `
  ${HISTORY_GLSL}
  ${SIMPLEX_NOISE_3D}

  attribute vec2 aGrid;
  attribute float aSeed;

  uniform sampler2D uCoverA;
  uniform sampler2D uCoverB;
  uniform float uMorph;
  uniform float uScatter;
  uniform float uTime;
  uniform float uBass;
  uniform float uSize;
  uniform float uSpacing;
  uniform float uPointScale;
  uniform float uRippleHeight;
  uniform float uRippleRows;
  uniform float uPointFill;

  varying vec3 vColor;
  varying float vFade;

  void main() {
    // Each point swaps to the new cover at its own moment during the morph
    float switchAt = aSeed * 0.7;
    float swap = smoothstep(switchAt, switchAt + 0.3, uMorph);
    vec3 color = mix(texture2D(uCoverA, aGrid).rgb, texture2D(uCoverB, aGrid).rgb, swap);
    float lum = dot(color, vec3(0.2126, 0.7152, 0.0722));

    vec2 centred = aGrid - 0.5;
    float dist = length(centred) * 2.0;
    // Kick drum region of the spectrum, from longer ago the further out the point is
    float ripple = historyAt(0.12, dist * uRippleRows);

    vec3 p = vec3(centred * uSize, 0.0);
    p.z += ripple * uRippleHeight + lum * 0.35;

    // Throw: the beat spring, plus a bigger burst through the middle of a cover change
    float burst = sin(3.14159265 * uMorph) * 1.5;
    float amount = max(0.0, uScatter) + burst;
    vec3 q = vec3(aGrid * 3.0, uTime * 0.15);
    vec3 drift = vec3(snoise(q), snoise(q + 17.0), snoise(q + 31.0));
    p += drift * amount * (0.5 + aSeed) * 2.5;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = uSpacing * uPointFill * uPointScale / -mv.z * (1.0 + amount * 0.3);

    vColor = color * (0.85 + ripple * 1.2 + uBass * 0.25);
    vFade = 1.0 - clamp(amount * 0.2, 0.0, 0.6);
  }
`

const fragmentShader = /* glsl */ `
  uniform float uOpacity;
  varying vec3 vColor;
  varying float vFade;

  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c);
    if (d > 0.5) discard;
    float edge = 1.0 - smoothstep(0.35, 0.5, d);
    gl_FragColor = vec4(vColor, edge * vFade * uOpacity);
  }
`

function coverUrl(track: Track | null): string | null {
  if (!track) return null
  if (isDeezerTrack(track) && track.album.cover_big) return track.album.cover_big
  return getTrackCover(track) || null
}

function buildGeometry(grid: number): THREE.BufferGeometry {
  const count = grid * grid
  const aGrid = new Float32Array(count * 2)
  const aSeed = new Float32Array(count)
  for (let y = 0; y < grid; y++) {
    for (let x = 0; x < grid; x++) {
      const i = y * grid + x
      aGrid[i * 2] = (x + 0.5) / grid
      aGrid[i * 2 + 1] = (y + 0.5) / grid
      // Stable pseudo-random per point, so the dissolve pattern is the same every time
      const h = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453
      aSeed[i] = h - Math.floor(h)
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3))
  geometry.setAttribute('aGrid', new THREE.BufferAttribute(aGrid, 2))
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(aSeed, 1))
  return geometry
}

/** A 2×2 texture of the cover's colours, shown until (or instead of) the real cover. */
function swatchTexture(swatches: string[]): THREE.DataTexture {
  const data = new Uint8Array(16)
  const color = new THREE.Color()
  for (let i = 0; i < 4; i++) {
    color.set(swatches[i % swatches.length])
    const [r, g, b] = [color.r, color.g, color.b].map(v =>
      Math.round(THREE.MathUtils.clamp(v, 0, 1) * 255)
    )
    data.set([r, g, b, 255], i * 4)
  }
  const texture = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat)
  texture.colorSpace = THREE.LinearSRGBColorSpace
  texture.magFilter = THREE.LinearFilter
  texture.needsUpdate = true
  return texture
}

export function AlbumDissolve({ accent }: { accent: AlbumColour }) {
  const quality = useVisualiserStore(state => state.quality)
  const currentTrack = usePlayerStore(state => state.currentTrack)
  const url = coverUrl(currentTrack)
  const camera = useThree(state => state.camera)
  const size = useThree(state => state.size)

  const groupRef = useRef<THREE.Group>(null)
  const materialRef = useRef<THREE.ShaderMaterial>(null)
  const scatter = useRef(createSpring(0))
  const wasBeat = useRef(false)
  /** Shown cover, incoming cover and how far (0–1) the change has got */
  const covers = useRef<{ a: THREE.Texture | null; b: THREE.Texture | null; morph: number }>({
    a: null,
    b: null,
    morph: 0,
  })

  const grid = CONFIG.GRID[quality]
  const geometry = useMemo(() => buildGeometry(grid), [grid])
  useEffect(() => () => geometry.dispose(), [geometry])

  const fallback = useMemo(() => swatchTexture(accent.swatches), [accent.swatches])
  useEffect(() => () => fallback.dispose(), [fallback])

  const uniforms = useMemo(
    () => ({
      ...historyUniforms(),
      uCoverA: { value: null as THREE.Texture | null },
      uCoverB: { value: null as THREE.Texture | null },
      uMorph: { value: 0 },
      uScatter: { value: 0 },
      uTime: { value: 0 },
      uBass: { value: 0 },
      uSize: { value: CONFIG.SIZE },
      uSpacing: { value: CONFIG.SIZE / grid },
      uPointScale: { value: 1 },
      uRippleHeight: { value: CONFIG.RIPPLE_HEIGHT },
      uRippleRows: { value: CONFIG.RIPPLE_ROWS },
      uPointFill: { value: CONFIG.POINT_FILL },
      uOpacity: { value: 1 },
    }),
    [grid]
  )

  // Load each new cover; the frame loop morphs to it once it arrives
  useEffect(() => {
    if (!url) return
    let cancelled = false
    const loader = new THREE.TextureLoader()
    loader.setCrossOrigin('anonymous')
    loader.load(
      url,
      texture => {
        if (cancelled) {
          texture.dispose()
          return
        }
        texture.colorSpace = THREE.SRGBColorSpace
        texture.minFilter = THREE.LinearFilter
        texture.generateMipmaps = false
        const c = covers.current
        if (!c.a) {
          c.a = texture
          c.morph = 0
        } else {
          // A change already under way: drop its target and head for this cover instead
          if (c.b && c.b !== c.a) c.b.dispose()
          c.b = texture
          c.morph = 0
        }
      },
      undefined,
      () => {
        // Cover failed to load (CORS, offline): the swatch colours stay
      }
    )
    return () => {
      cancelled = true
    }
  }, [url])

  useEffect(
    () => () => {
      const c = covers.current
      c.a?.dispose()
      if (c.b && c.b !== c.a) c.b.dispose()
      c.a = null
      c.b = null
    },
    []
  )

  useFrame(({ clock }, delta) => {
    const material = materialRef.current
    if (!material || !groupRef.current) return
    const dt = Math.min(delta, 0.1)
    const { albumDissolveOpacity, bassPower, beat, beatConfidence } = useVisualiserStore.getState()
    const history = advanceHistory(clock.elapsedTime)

    const c = covers.current
    if (c.b) {
      c.morph = Math.min(1, c.morph + dt / CONFIG.MORPH_S)
      if (c.morph >= 1) {
        c.a?.dispose()
        c.a = c.b
        c.b = null
        c.morph = 0
      }
    }

    if (beat && !wasBeat.current) {
      scatter.current.velocity +=
        CONFIG.SCATTER_KICK * (0.4 + 0.6 * beatConfidence) * (0.6 + bassPower)
    }
    wasBeat.current = beat
    stepSpring(scatter.current, 0, CONFIG.SCATTER_STIFFNESS, CONFIG.SCATTER_DAMPING, dt)

    const u = material.uniforms
    const shown = c.a ?? fallback
    u.uCoverA.value = shown
    u.uCoverB.value = c.b ?? shown
    u.uMorph.value = c.b ? c.morph : 0
    u.uScatter.value = scatter.current.value
    u.uTime.value = clock.elapsedTime
    u.uBass.value = bassPower
    u.uHead.value = history.head
    u.uOpacity.value = albumDissolveOpacity
    // Pixels per world unit at distance 1, for sizing points in perspective
    const fov = (camera as THREE.PerspectiveCamera).fov ?? 60
    u.uPointScale.value = size.height / 2 / Math.tan(THREE.MathUtils.degToRad(fov) / 2)

    // Face the camera as it orbits, so the cover is always seen straight on
    groupRef.current.rotation.y = Math.atan2(camera.position.x, camera.position.z)
  })

  return (
    <group ref={groupRef}>
      <points geometry={geometry} frustumCulled={false} raycast={() => null}>
        <shaderMaterial
          ref={materialRef}
          vertexShader={vertexShader}
          fragmentShader={fragmentShader}
          uniforms={uniforms}
          transparent
          depthWrite={false}
        />
      </points>
    </group>
  )
}
