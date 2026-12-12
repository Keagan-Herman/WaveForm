import { CopyPass, Effect, EffectAttribute } from 'postprocessing'
import * as THREE from 'three'

/**
 * Dissolves from the previous scene to the new one when the visual layer changes.
 *
 * How it works: every frame, the finished frame (after bloom and the other effects) is copied
 * into a history target. When a transition starts, that copy holds the last frame of the old
 * scene, so it is frozen as the snapshot and the history copy moves to the other target. The
 * shader then reveals the live new scene through a noise mask, with a thin accent-coloured
 * edge, while the snapshot drifts slightly toward the viewer so it doesn't read as a freeze.
 *
 * The CONVOLUTION attribute is set only so @react-three/postprocessing puts this effect in its
 * own pass. Its input is then the fully processed frame, so the snapshot and the live frame
 * match (otherwise bloom from the new scene would glow over the old one).
 */
const fragmentShader = /* glsl */ `
uniform sampler2D uSnapshot;
uniform float uProgress;
uniform float uActive;
uniform float uSoft;
uniform vec3 uEdgeColor;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    v += amp * valueNoise(p);
    p *= 2.03;
    amp *= 0.5;
  }
  return v;
}

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  if (uActive < 0.5) {
    outputColor = inputColor;
    return;
  }

  // Old frame drifts a little toward the viewer (none with reduced motion)
  vec2 snapUv = (uv - 0.5) * (1.0 - 0.06 * uProgress * (1.0 - uSoft)) + 0.5;
  vec4 oldColor = texture2D(uSnapshot, snapUv);

  // Mask: noise plus distance from the centre, so the new scene opens from the middle out.
  // With reduced motion it is a plain crossfade.
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
  // Distance is normalised to the corner, so any aspect ratio finishes at the same time
  float radial = length(p) / length(vec2(aspect, 1.0) * 0.5);
  float field = fbm(p * 3.5 + 7.0) * 0.65 + radial * 0.55;
  float edgeWidth = 0.08;
  // Spread the threshold so progress 0 shows only the old scene and 1 only the new
  float threshold = uProgress * (1.2 + edgeWidth) - edgeWidth;
  float reveal = 1.0 - smoothstep(threshold, threshold + edgeWidth, field);
  reveal = mix(reveal, uProgress, uSoft);

  // Glowing seam where the two scenes meet
  float seamDist = abs(field - threshold - edgeWidth * 0.5);
  float seam = (1.0 - smoothstep(0.0, edgeWidth, seamDist)) * (1.0 - uSoft);
  seam *= 1.0 - uProgress * uProgress;

  vec3 color = mix(oldColor.rgb, inputColor.rgb, reveal) + uEdgeColor * seam * 1.5;
  outputColor = vec4(color, max(inputColor.a, oldColor.a));
}
`

const DURATION_S = 1.2
const DURATION_REDUCED_S = 0.5

export class SceneDissolveEffect extends Effect {
  private targets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget]
  private passes: [CopyPass, CopyPass]
  /** Index of the target that receives the per-frame copy; the other holds the snapshot. */
  private historyIndex = 0
  private progress = 1
  private pendingStart = false
  private reducedMotion = false

  private readonly uSnapshot = new THREE.Uniform<THREE.Texture | null>(null)
  private readonly uProgress = new THREE.Uniform(1)
  private readonly uActive = new THREE.Uniform(0)
  private readonly uSoft = new THREE.Uniform(0)
  private readonly uEdgeColor = new THREE.Uniform(new THREE.Color('#ffffff'))

  constructor() {
    super('SceneDissolveEffect', fragmentShader, {
      attributes: EffectAttribute.CONVOLUTION,
    })
    this.uniforms.set('uSnapshot', this.uSnapshot)
    this.uniforms.set('uProgress', this.uProgress)
    this.uniforms.set('uActive', this.uActive)
    this.uniforms.set('uSoft', this.uSoft)
    this.uniforms.set('uEdgeColor', this.uEdgeColor)

    const makeTarget = () =>
      new THREE.WebGLRenderTarget(1, 1, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        stencilBuffer: false,
      })
    this.targets = [makeTarget(), makeTarget()]
    this.passes = [new CopyPass(this.targets[0], false), new CopyPass(this.targets[1], false)]
  }

  /** Call when the visual layer changes. The snapshot is taken in the next update(). */
  start() {
    // A change during a running dissolve keeps the current snapshot and lets the reveal
    // carry on into the newest scene, rather than popping back to a half-blended frame.
    if (this.progress < 1) return
    this.pendingStart = true
  }

  setEdgeColor(hex: string) {
    this.uEdgeColor.value.set(hex)
  }

  setReducedMotion(value: boolean) {
    this.reducedMotion = value
    this.uSoft.value = value ? 1 : 0
  }

  update(renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget, deltaTime = 0) {
    if (this.pendingStart) {
      this.pendingStart = false
      // The history target holds the last frame of the old scene: freeze it as the snapshot,
      // and send future copies to the other target
      this.uSnapshot.value = this.targets[this.historyIndex].texture
      this.historyIndex = 1 - this.historyIndex
      this.progress = 0
    }

    if (this.progress < 1) {
      const duration = this.reducedMotion ? DURATION_REDUCED_S : DURATION_S
      this.progress = Math.min(1, this.progress + Math.min(deltaTime, 0.1) / duration)
    }

    // Ease in and out so the first and last frames move slowly
    const t = this.progress
    this.uProgress.value = t * t * (3 - 2 * t)
    this.uActive.value = this.progress < 1 ? 1 : 0

    // Keep a copy of this frame for the next transition (one full-screen copy per frame)
    this.passes[this.historyIndex].render(renderer, inputBuffer, null)
  }

  initialize(_renderer: THREE.WebGLRenderer, _alpha: boolean, frameBufferType: number) {
    // Match the composer's buffers (half float), so bright values survive the copy
    for (const target of this.targets) {
      target.texture.type = frameBufferType as THREE.TextureDataType
      target.dispose() // re-allocate with the new type on next use
    }
  }

  setSize(width: number, height: number) {
    for (const target of this.targets) target.setSize(width, height)
  }

  dispose() {
    for (const target of this.targets) target.dispose()
    for (const pass of this.passes) pass.dispose()
    super.dispose()
  }
}
