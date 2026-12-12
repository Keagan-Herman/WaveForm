import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { useVisualiserStore, type QualityLevel } from '@/stores/visualiserStore'
import { brightnessShift } from '@/lib/palette'
import { lineScroll } from '@/lib/spectrumHistory'
import type { AlbumColour } from '@/hooks/useAlbumColour'
import { HISTORY_GLSL, advanceHistory, historyUniforms } from './spectrumHistoryTexture'

/**
 * Ridgelines: the last few seconds of the spectrum as a stack of lines, newest at the front,
 * each one sliding back as it ages. Each line is filled with the background below it, so it
 * hides the lines behind, which is what gives the stacked-ridge look.
 *
 * Every line is one strip of a single mesh, displaced in the vertex shader from the shared
 * spectrum history texture, so the whole mode is one draw call and no per-frame CPU work
 * beyond a few uniforms.
 */

const CONFIG = {
  /** Lines and the segments along each line, by quality */
  LINES: { Low: 32, Medium: 48, Epic: 64 } satisfies Record<QualityLevel, number>,
  SEGMENTS: { Low: 96, Medium: 160, Epic: 256 } satisfies Record<QualityLevel, number>,
  /** History rows each line stands for. 2 rows at 30 rows/s: lines move back 15 a second. */
  ROWS_PER_LINE: 2,
  WIDTH: 16,
  /** World depth the stack covers, whatever the line count */
  DEPTH: 18,
  FRONT_Z: 5,
  BASE_Y: -2.6,
  /** How much higher each line sits than the one in front, as a share of DEPTH per line */
  RISE: 0.16,
  AMPLITUDE: 2.4,
  /** How far each line's fill reaches below it, enough to cover the lines behind */
  FILL_DEPTH: 3,
  LINE_PX: 2,
}

const vertexShader = /* glsl */ `
  ${HISTORY_GLSL}

  attribute float aX;
  attribute float aTop;
  attribute float aLine;

  uniform float uLines;
  uniform float uScroll;
  uniform float uAgeOffset;
  uniform float uRowsPerLine;
  uniform float uSpacing;
  uniform float uRise;
  uniform float uWidth;
  uniform float uFrontZ;
  uniform float uBaseY;
  uniform float uAmplitude;
  uniform float uFillDepth;

  varying float vDrop;
  varying float vLevel;
  varying float vSlot;

  void main() {
    // Slot 0 is the front. Lines drift back by uScroll of a spacing between rows.
    float slot = aLine + uScroll;
    float age = aLine * uRowsPerLine + uAgeOffset;

    // Mirrored, so the bass sits in the middle of each line and the treble at both ends
    float across = abs(aX * 2.0 - 1.0);
    float level = historyAt(across, age);

    // Flat near the ends, like the classic pulsar plot
    float envelope = 1.0 - smoothstep(0.55, 0.98, across);
    // A small fixed wobble so quiet passages still read as lines rather than rulers
    float wobble = 0.035 * sin(aX * 91.0 + aLine * 7.13) * sin(aX * 37.0 + aLine * 3.31);
    float height = (uAmplitude * pow(level, 1.6) + wobble) * envelope;

    float baseY = uBaseY + slot * uRise;
    float topY = baseY + height;
    float y = aTop > 0.5 ? topY : baseY - uFillDepth;

    vDrop = topY - y;
    vLevel = level * envelope;
    vSlot = slot;

    vec3 p = vec3((aX - 0.5) * uWidth, y, uFrontZ - slot * uSpacing);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`

const fragmentShader = /* glsl */ `
  uniform vec3 uLineColor;
  uniform vec3 uFillColor;
  uniform float uLines;
  uniform float uLinePx;
  uniform float uOpacity;

  varying float vDrop;
  varying float vLevel;
  varying float vSlot;

  void main() {
    // Line thickness in screen pixels whatever the distance
    float w = fwidth(vDrop);
    float line = 1.0 - smoothstep((uLinePx - 1.0) * w, uLinePx * w, vDrop);

    // New lines fade in at the front, old ones fade out at the back, so nothing pops
    float fadeIn = clamp(vSlot, 0.0, 1.0);
    float fadeOut = clamp(uLines - vSlot, 0.0, 1.0);
    float distance = vSlot / uLines;

    // Peaks go above 1, so bloom picks them out
    vec3 lineColor = uLineColor * (0.55 + vLevel * 2.6) * mix(1.0, 0.3, distance);
    vec3 color = mix(uFillColor, lineColor, line * fadeIn * fadeOut);

    gl_FragColor = vec4(color, uOpacity);
  }
`

function buildGeometry(lines: number, segments: number): THREE.BufferGeometry {
  const vertsPerLine = (segments + 1) * 2
  const aX = new Float32Array(lines * vertsPerLine)
  const aTop = new Float32Array(lines * vertsPerLine)
  const aLine = new Float32Array(lines * vertsPerLine)
  const index = new Uint32Array(lines * segments * 6)

  let v = 0
  let k = 0
  for (let line = 0; line < lines; line++) {
    const first = v
    for (let s = 0; s <= segments; s++) {
      for (let top = 1; top >= 0; top--) {
        aX[v] = s / segments
        aTop[v] = top
        aLine[v] = line
        v++
      }
    }
    for (let s = 0; s < segments; s++) {
      const t0 = first + s * 2
      const b0 = t0 + 1
      const t1 = t0 + 2
      const b1 = t0 + 3
      index[k++] = t0
      index[k++] = b0
      index[k++] = t1
      index[k++] = t1
      index[k++] = b0
      index[k++] = b1
    }
  }

  const geometry = new THREE.BufferGeometry()
  // three needs a position attribute to draw; the shader builds positions from the others
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(v * 3), 3))
  geometry.setAttribute('aX', new THREE.BufferAttribute(aX, 1))
  geometry.setAttribute('aTop', new THREE.BufferAttribute(aTop, 1))
  geometry.setAttribute('aLine', new THREE.BufferAttribute(aLine, 1))
  geometry.setIndex(new THREE.BufferAttribute(index, 1))
  return geometry
}

export function Ridgelines({ accent }: { accent: AlbumColour }) {
  const quality = useVisualiserStore(state => state.quality)
  const groupRef = useRef<THREE.Group>(null)
  const materialRef = useRef<THREE.ShaderMaterial>(null)

  const lines = CONFIG.LINES[quality]
  const geometry = useMemo(() => buildGeometry(lines, CONFIG.SEGMENTS[quality]), [lines, quality])
  useEffect(() => () => geometry.dispose(), [geometry])

  const uniforms = useMemo(
    () => ({
      ...historyUniforms(),
      uLines: { value: lines },
      uScroll: { value: 0 },
      uAgeOffset: { value: 0 },
      uRowsPerLine: { value: CONFIG.ROWS_PER_LINE },
      uSpacing: { value: CONFIG.DEPTH / lines },
      uRise: { value: (CONFIG.RISE * CONFIG.DEPTH) / lines },
      uWidth: { value: CONFIG.WIDTH },
      uFrontZ: { value: CONFIG.FRONT_Z },
      uBaseY: { value: CONFIG.BASE_Y },
      uAmplitude: { value: CONFIG.AMPLITUDE },
      uFillDepth: { value: CONFIG.FILL_DEPTH },
      uLinePx: { value: CONFIG.LINE_PX },
      uLineColor: { value: new THREE.Color() },
      uFillColor: { value: new THREE.Color() },
      uOpacity: { value: 1 },
    }),
    [lines]
  )

  const accentBase = useMemo(() => new THREE.Color(accent.palette.accent), [accent.palette.accent])
  const accentShift = useMemo(() => new THREE.Color(accent.swatches[1]), [accent.swatches])
  const fillColor = useMemo(
    () => new THREE.Color(accent.palette.background).multiplyScalar(0.6),
    [accent.palette.background]
  )

  useFrame(({ clock, camera }) => {
    const material = materialRef.current
    if (!material || !groupRef.current) return
    const { ridgelinesOpacity, spectralCentroid } = useVisualiserStore.getState()

    const history = advanceHistory(clock.elapsedTime)
    const { ageOffset, scroll } = lineScroll(history.pushes, history.phase, CONFIG.ROWS_PER_LINE)
    const u = material.uniforms
    u.uHead.value = history.head
    u.uAgeOffset.value = ageOffset
    u.uScroll.value = scroll
    u.uLineColor.value.lerpColors(accentBase, accentShift, brightnessShift(spectralCentroid))
    u.uFillColor.value.copy(fillColor)
    u.uOpacity.value = ridgelinesOpacity
    // Opaque once faded in, so the fills hide the lines behind through the depth buffer
    material.transparent = ridgelinesOpacity < 1

    // Always face the camera as it orbits, so the stack reads front to back
    groupRef.current.rotation.y = Math.atan2(camera.position.x, camera.position.z)
  })

  return (
    <group ref={groupRef}>
      <mesh geometry={geometry} frustumCulled={false} raycast={() => null}>
        <shaderMaterial
          ref={materialRef}
          vertexShader={vertexShader}
          fragmentShader={fragmentShader}
          uniforms={uniforms}
          side={THREE.DoubleSide}
        />
      </mesh>
    </group>
  )
}
