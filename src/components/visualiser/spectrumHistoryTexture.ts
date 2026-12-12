import * as THREE from 'three'
import { audioEngine } from '@/audio/AudioEngine'
import {
  HISTORY_BARS,
  HISTORY_ROWS,
  HISTORY_ROWS_PER_SECOND,
  SpectrumHistory,
} from '@/lib/spectrumHistory'

/**
 * The one spectrum history the history modes share, and a texture over its bytes.
 *
 * Bars run along the texture's width (u = 0 is 30 Hz, u = 1 is 16 kHz) and rows along its
 * height. The rows are a ring, so the height wraps: a shader finds the row for an age with
 * (uHead - age + 0.5) / rows, which HISTORY_GLSL below does. The whole texture is 16 KB, so it
 * is uploaded whole when a row changes rather than one row at a time.
 */

const history = new SpectrumHistory(HISTORY_BARS, HISTORY_ROWS, HISTORY_ROWS_PER_SECOND)
let texture: THREE.DataTexture | null = null

export function getHistoryTexture(): THREE.DataTexture {
  if (!texture) {
    texture = new THREE.DataTexture(
      history.data,
      HISTORY_BARS,
      HISTORY_ROWS,
      THREE.RedFormat,
      THREE.UnsignedByteType
    )
    texture.minFilter = THREE.LinearFilter
    texture.magFilter = THREE.LinearFilter
    texture.wrapS = THREE.ClampToEdgeWrapping
    texture.wrapT = THREE.RepeatWrapping
    texture.needsUpdate = true
  }
  return texture
}

/**
 * Moves the history on to this frame. Every history mode calls it from its useFrame with the
 * canvas clock; the second and later calls in a frame do nothing.
 */
export function advanceHistory(timeS: number): SpectrumHistory {
  const tex = getHistoryTexture()
  if (history.advance(timeS, audioEngine.getFrequencyData())) tex.needsUpdate = true
  return history
}

/**
 * GLSL for reading the history. Declares uHistory and uHead, which every material that
 * includes it must have in its uniforms (historyUniforms() makes them).
 * historyAt(x, age): level 0–1 of bar position x (0–1) in the row `age` rows old (0 newest,
 * fractional ages blend two rows).
 */
export const HISTORY_GLSL = /* glsl */ `
  uniform sampler2D uHistory;
  uniform float uHead;
  const float HISTORY_ROWS = ${HISTORY_ROWS.toFixed(1)};

  float historyAt(float x, float age) {
    // Past the oldest row the ring would wrap into the newest, so clamp
    float a = clamp(age, 0.0, HISTORY_ROWS - 1.0);
    return texture2D(uHistory, vec2(x, (uHead - a + 0.5) / HISTORY_ROWS)).r;
  }
`

export function historyUniforms() {
  return {
    uHistory: { value: getHistoryTexture() },
    uHead: { value: 0 },
  }
}

export { HISTORY_ROWS, HISTORY_ROWS_PER_SECOND }
