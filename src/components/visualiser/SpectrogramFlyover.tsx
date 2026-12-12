import { useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { useVisualiserStore, type QualityLevel } from '@/stores/visualiserStore'
import { brightnessShift } from '@/lib/palette'
import type { AlbumColour } from '@/hooks/useAlbumColour'
import {
  HISTORY_GLSL,
  HISTORY_ROWS,
  advanceHistory,
  historyUniforms,
} from './spectrumHistoryTexture'

/**
 * Spectrogram flyover: the spectrum history laid out as a landscape that rolls toward you.
 * New sound rises on the horizon and travels to the front over about four seconds.
 *
 * The spectrum is mirrored across the width with the bass at both edges, so loud low end
 * builds canyon walls and the treble runs down a lower valley in the middle. Height and
 * colour both come from the shared history texture in the vertex shader; the surface is one
 * plane with no per-frame CPU work beyond a few uniforms.
 */

const CONFIG = {
  SEGMENTS: { Low: 64, Medium: 128, Epic: 192 } satisfies Record<QualityLevel, number>,
  WIDTH: 26,
  DEPTH: 42,
  /** Where the plane sits: its far edge is the horizon, its near edge passes under the camera */
  CENTER_Z: -9,
  BASE_Y: -2.6,
  AMPLITUDE: 3.6,
  /** History rows between the cross lines of the grid; they move with the music */
  GRID_ROWS: 4,
  GRID_COLUMNS: 24,
}

const vertexShader = /* glsl */ `
  ${HISTORY_GLSL}

  uniform float uPhase;
  uniform float uAmplitude;

  varying float vLevel;
  varying float vAge01;
  varying float vRow;
  varying float vAcross;
  varying vec3 vWorld;

  void main() {
    // uv.y = 1 is the far edge (newest), uv.y = 0 the near edge (oldest)
    float place = (1.0 - uv.y) * (HISTORY_ROWS - 1.0);
    // Between rows everything slides forward by the fraction of the next row already due
    float age = place - uPhase;

    float side = abs(uv.x * 2.0 - 1.0); // 0 in the middle, 1 at the edges
    float level = historyAt(1.0 - side, age); // bass (x = 0) at the edges
    // Keep a low road down the middle so the valley reads as a path
    float shape = 0.25 + 0.75 * smoothstep(0.0, 0.35, side);
    float height = uAmplitude * pow(level, 1.4) * shape;

    vec3 p = position;
    p.z += height; // the plane is rotated flat, so its z is world up

    vLevel = level;
    vAge01 = place / (HISTORY_ROWS - 1.0);
    vRow = age;
    vAcross = uv.x;
    vec4 world = modelMatrix * vec4(p, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`

const fragmentShader = /* glsl */ `
  uniform vec3 uDeep;
  uniform vec3 uSecondary;
  uniform vec3 uAccent;
  uniform float uPushMod;
  uniform float uGridRows;
  uniform float uGridColumns;
  uniform float uBass;
  uniform float uOpacity;

  varying float vLevel;
  varying float vAge01;
  varying float vRow;
  varying float vAcross;
  varying vec3 vWorld;

  float gridLine(float coord) {
    float d = abs(fract(coord) - 0.5);
    float w = fwidth(coord);
    return 1.0 - smoothstep(0.5 - w * 1.2, 0.5, d);
  }

  void main() {
    // Colour by level: deep background, then the cover's second colour, then the accent,
    // with the loudest peaks pushed past 1 for bloom
    vec3 color = mix(uDeep, uSecondary * 0.5, smoothstep(0.05, 0.45, vLevel));
    color = mix(color, uAccent * 1.2, smoothstep(0.4, 0.85, vLevel));
    color += uAccent * pow(vLevel, 6.0) * 2.5;

    // Simple light from the surface slope, so ridges have a lit and a shaded side
    vec3 normal = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
    float light = 0.55 + 0.45 * abs(dot(normal, normalize(vec3(0.3, 1.0, 0.4))));
    color *= light;

    // A faint grid. The cross lines are tied to the music's rows, so they travel with it.
    float rowId = uPushMod - vRow;
    float grid = max(gridLine(rowId / uGridRows), gridLine(vAcross * uGridColumns));
    color += uAccent * grid * (0.12 + uBass * 0.25);

    // Fade in on the horizon and out at the near edge
    float fade = smoothstep(0.0, 0.12, vAge01) * (1.0 - smoothstep(0.85, 1.0, vAge01));
    gl_FragColor = vec4(color, fade * uOpacity);
  }
`

export function SpectrogramFlyover({ accent }: { accent: AlbumColour }) {
  const quality = useVisualiserStore(state => state.quality)
  const groupRef = useRef<THREE.Group>(null)
  const materialRef = useRef<THREE.ShaderMaterial>(null)
  const segments = CONFIG.SEGMENTS[quality]

  const uniforms = useMemo(
    () => ({
      ...historyUniforms(),
      uPhase: { value: 0 },
      uAmplitude: { value: CONFIG.AMPLITUDE },
      uDeep: { value: new THREE.Color() },
      uSecondary: { value: new THREE.Color() },
      uAccent: { value: new THREE.Color() },
      uPushMod: { value: 0 },
      uGridRows: { value: CONFIG.GRID_ROWS },
      uGridColumns: { value: CONFIG.GRID_COLUMNS },
      uBass: { value: 0 },
      uOpacity: { value: 1 },
    }),
    []
  )

  const deep = useMemo(
    () => new THREE.Color(accent.palette.background).multiplyScalar(0.8),
    [accent.palette.background]
  )
  const secondary = useMemo(() => new THREE.Color(accent.swatches[1]), [accent.swatches])
  const accentBase = useMemo(() => new THREE.Color(accent.palette.accent), [accent.palette.accent])

  useFrame(({ clock, camera }) => {
    const material = materialRef.current
    if (!material || !groupRef.current) return
    const { flyoverOpacity, bassPower, spectralCentroid } = useVisualiserStore.getState()
    const history = advanceHistory(clock.elapsedTime)

    const u = material.uniforms
    u.uHead.value = history.head
    u.uPhase.value = history.phase
    u.uPushMod.value = history.pushes % CONFIG.GRID_ROWS
    u.uBass.value = bassPower
    u.uOpacity.value = flyoverOpacity
    u.uDeep.value.copy(deep)
    u.uSecondary.value.copy(secondary)
    u.uAccent.value.lerpColors(accentBase, secondary, brightnessShift(spectralCentroid) * 0.5)

    // Keep the horizon opposite the camera as it orbits, so the land always rolls toward you
    groupRef.current.rotation.y = Math.atan2(camera.position.x, camera.position.z)
  })

  return (
    <group ref={groupRef}>
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, CONFIG.BASE_Y, CONFIG.CENTER_Z]}
        frustumCulled={false}
        raycast={() => null}
      >
        <planeGeometry args={[CONFIG.WIDTH, CONFIG.DEPTH, segments, segments]} />
        <shaderMaterial
          ref={materialRef}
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
