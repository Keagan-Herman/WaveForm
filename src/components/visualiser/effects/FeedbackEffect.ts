import { Effect, ShaderPass } from 'postprocessing'
import * as THREE from 'three'
import { decayFactor } from '@/lib/spring'

/**
 * Frame feedback, the core MilkDrop trick: the previous frame is zoomed in a touch, turned a
 * touch and faded, and the new frame is drawn over it. Moving bright things leave trails, and
 * steady zoom turns them into a tunnel.
 *
 * Each frame, update() runs one full-screen pass that writes max(current, warped previous ×
 * decay) into a ping-pong target. The effect itself only reads that target, so it adds one
 * pass and one texture read to the chain. max() rather than addition keeps HDR values from
 * building up into a white-out.
 *
 * Put it first among the effects, so it works on the raw scene and the rest (bloom, tone
 * mapping) apply on top.
 */

const accumulateVertexShader = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`

const accumulateFragmentShader = /* glsl */ `
uniform sampler2D inputBuffer;
uniform sampler2D uPrevious;
uniform float uDecay;
uniform float uZoom;
uniform float uRotate;
uniform float uAspect;
varying vec2 vUv;

void main() {
  // Warp the previous frame about the centre, in square units so rotation doesn't shear
  vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0);
  float c = cos(uRotate);
  float s = sin(uRotate);
  p = mat2(c, -s, s, c) * p * uZoom;
  vec2 prevUv = p / vec2(uAspect, 1.0) + 0.5;

  // Nothing comes in from outside the frame
  vec2 inside = step(vec2(0.0), prevUv) * step(prevUv, vec2(1.0));
  vec3 previous = texture2D(uPrevious, prevUv).rgb * uDecay * inside.x * inside.y;

  vec3 current = texture2D(inputBuffer, vUv).rgb;
  gl_FragColor = vec4(max(current, previous), 1.0);
}
`

const fragmentShader = /* glsl */ `
uniform sampler2D uAccum;
uniform float uStrength;

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 trails = texture2D(uAccum, uv).rgb;
  outputColor = vec4(mix(inputColor.rgb, trails, uStrength), inputColor.a);
}
`

/** How long a trail takes to fade to about a third, in seconds. */
const TRAIL_TAU_S = 0.1
/** Zoom per second at rest and the extra the bass adds. */
const ZOOM_BASE_PER_S = 0.06
const ZOOM_BASS_PER_S = 0.22
/** A slow turn, in radians per second, so trails curl a little. */
const ROTATE_PER_S = 0.04

export class FeedbackEffect extends Effect {
  private readonly targets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget]
  private readonly material: THREE.ShaderMaterial
  private readonly pass: ShaderPass
  private readIndex = 0
  private active = false

  private readonly uAccum = new THREE.Uniform<THREE.Texture | null>(null)
  private readonly uStrength = new THREE.Uniform(0)

  /** 0 turns the effect off (and skips its pass); 1 is full trails. Set every frame. */
  strength = 1
  /** Bass power, 0 to 1. Drives the zoom speed. */
  drive = 0
  /** No zoom or turn, only the fade. */
  reducedMotion = false

  constructor() {
    super('FeedbackEffect', fragmentShader)
    this.uniforms.set('uAccum', this.uAccum)
    this.uniforms.set('uStrength', this.uStrength)

    const makeTarget = () =>
      new THREE.WebGLRenderTarget(1, 1, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        stencilBuffer: false,
      })
    this.targets = [makeTarget(), makeTarget()]

    this.material = new THREE.ShaderMaterial({
      vertexShader: accumulateVertexShader,
      fragmentShader: accumulateFragmentShader,
      uniforms: {
        inputBuffer: { value: null },
        uPrevious: { value: null },
        uDecay: { value: 0 },
        uZoom: { value: 1 },
        uRotate: { value: 0 },
        uAspect: { value: 1 },
      },
      depthTest: false,
      depthWrite: false,
    })
    this.pass = new ShaderPass(this.material, 'inputBuffer')
  }

  update(renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget, deltaTime = 0) {
    if (this.strength <= 0) {
      this.uStrength.value = 0
      this.active = false
      return
    }

    // Coming back on: clear old trails so a stale frame doesn't flash in
    if (!this.active) {
      const previousTarget = renderer.getRenderTarget()
      for (const target of this.targets) {
        renderer.setRenderTarget(target)
        renderer.clear(true, false, false)
      }
      renderer.setRenderTarget(previousTarget)
      this.active = true
    }

    const dt = Math.min(Math.max(deltaTime, 0), 0.1)
    const motion = this.reducedMotion ? 0 : 1
    const u = this.material.uniforms
    const read = this.targets[this.readIndex]
    const write = this.targets[1 - this.readIndex]

    u.uPrevious.value = read.texture
    u.uDecay.value = decayFactor(dt, TRAIL_TAU_S)
    u.uZoom.value = 1 - (ZOOM_BASE_PER_S + ZOOM_BASS_PER_S * this.drive) * dt * motion
    u.uRotate.value = ROTATE_PER_S * dt * motion

    this.pass.render(renderer, inputBuffer, write)
    this.readIndex = 1 - this.readIndex

    this.uAccum.value = write.texture
    this.uStrength.value = Math.min(this.strength, 1)
  }

  initialize(renderer: THREE.WebGLRenderer, alpha: boolean, frameBufferType: number) {
    // Match the composer's buffers (half float), so bright values survive the feedback loop
    for (const target of this.targets) {
      target.texture.type = frameBufferType as THREE.TextureDataType
      target.dispose() // re-allocate with the new type on next use
    }
    this.pass.initialize(renderer, alpha, frameBufferType)
  }

  setSize(width: number, height: number) {
    for (const target of this.targets) target.setSize(width, height)
    this.material.uniforms.uAspect.value = width / Math.max(height, 1)
    this.active = false // the old trails are the wrong size now
  }

  dispose() {
    for (const target of this.targets) target.dispose()
    this.pass.dispose()
    this.material.dispose()
    super.dispose()
  }
}
