import * as THREE from 'three'
import {
  GPUComputationRenderer,
  type Variable,
} from 'three/examples/jsm/misc/GPUComputationRenderer.js'

/**
 * Shared pieces for particle systems that live on the GPU. Each particle is one texel of a
 * square float texture (xyz plus one spare channel); a fragment shader advances every texel
 * once a frame and ping-pongs between two copies (three's GPUComputationRenderer). Drawing is
 * a Points mesh whose vertex shader reads its texel back, so particle data never comes to the
 * CPU and the CPU cost stays the same at 4 thousand particles or a million.
 */

export { GPUComputationRenderer, type Variable }

/**
 * Full floats where the GPU can render to them, which is nearly everywhere WebGL2 runs; half
 * floats otherwise. Half floats are fine for velocities and nearby positions, coarse for
 * positions far from the origin.
 */
export function computeDataType(renderer: THREE.WebGLRenderer): THREE.TextureDataType {
  return renderer.extensions.has('EXT_color_buffer_float') ? THREE.FloatType : THREE.HalfFloatType
}

/** A square float texture to start a compute variable from, filled by `fill(texelIndex, out)`. */
export function startTexture(
  size: number,
  fill: (index: number, out: Float32Array, offset: number) => void
): THREE.DataTexture {
  const data = new Float32Array(size * size * 4)
  for (let i = 0; i < size * size; i++) fill(i, data, i * 4)
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.FloatType)
  texture.needsUpdate = true
  return texture
}

/**
 * One point per texel. The vertex position holds the texel's centre in uv (xy), which the
 * vertex shader uses to read the particle, and a stable random number (z). Keeping it in the
 * position attribute avoids a second array of a million entries.
 */
export function particleGeometry(size: number): THREE.BufferGeometry {
  const count = size * size
  const position = new Float32Array(count * 3)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 3
      position[i] = (x + 0.5) / size
      position[i + 1] = (y + 0.5) / size
      const h = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453
      position[i + 2] = h - Math.floor(h)
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3))
  return geometry
}

/** Hash used by both the compute and the draw shaders, so they agree on per-particle values. */
export const HASH_GLSL = /* glsl */ `
  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
`
