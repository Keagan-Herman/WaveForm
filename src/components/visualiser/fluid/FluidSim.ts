import * as THREE from 'three'
import { gridSize } from '@/lib/fluidPlan'

/**
 * A small grid fluid solver on the GPU (Jos Stam's "Stable Fluids", the same scheme as the
 * well-known WebGL fluid demos): advect, add vorticity, project to divergence-free with a few
 * Jacobi pressure steps. Velocity runs on a coarse grid and dye on a finer one.
 *
 * It owns its render targets and a one-quad scene, and draws with the app's renderer. Callers
 * add splats and call step() once a frame, then read `dye` for display. Nothing here touches
 * React or the store.
 */

export interface FluidSettings {
  /** Short side of the velocity grid, in cells */
  simResolution: number
  /** Short side of the dye grid, in texels */
  dyeResolution: number
  pressureIterations: number
  /** How fast dye and velocity fade: value / (1 + dissipation * dt) each step */
  densityDissipation: number
  velocityDissipation: number
  /** Share of last frame's pressure kept as the starting guess */
  pressureKeep: number
  /** Vorticity confinement strength: higher keeps small swirls alive */
  curl: number
}

const baseVertex = /* glsl */ `
  uniform vec2 texelSize;
  varying vec2 vUv;
  varying vec2 vL;
  varying vec2 vR;
  varying vec2 vT;
  varying vec2 vB;
  void main() {
    vUv = uv;
    vL = vUv - vec2(texelSize.x, 0.0);
    vR = vUv + vec2(texelSize.x, 0.0);
    vT = vUv + vec2(0.0, texelSize.y);
    vB = vUv - vec2(0.0, texelSize.y);
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

const splatShader = /* glsl */ `
  uniform sampler2D uTarget;
  uniform float aspectRatio;
  uniform vec3 color;
  uniform vec2 point;
  uniform float radius;
  varying vec2 vUv;
  void main() {
    vec2 p = vUv - point;
    p.x *= aspectRatio;
    vec3 splat = exp(-dot(p, p) / radius) * color;
    gl_FragColor = vec4(texture2D(uTarget, vUv).xyz + splat, 1.0);
  }
`

const advectionShader = /* glsl */ `
  uniform sampler2D uVelocity;
  uniform sampler2D uSource;
  uniform vec2 velocityTexelSize;
  uniform float dt;
  uniform float dissipation;
  varying vec2 vUv;
  void main() {
    vec2 coord = vUv - dt * texture2D(uVelocity, vUv).xy * velocityTexelSize;
    gl_FragColor = texture2D(uSource, coord) / (1.0 + dissipation * dt);
  }
`

const divergenceShader = /* glsl */ `
  uniform sampler2D uVelocity;
  varying vec2 vUv;
  varying vec2 vL;
  varying vec2 vR;
  varying vec2 vT;
  varying vec2 vB;
  void main() {
    float L = texture2D(uVelocity, vL).x;
    float R = texture2D(uVelocity, vR).x;
    float T = texture2D(uVelocity, vT).y;
    float B = texture2D(uVelocity, vB).y;
    vec2 C = texture2D(uVelocity, vUv).xy;
    // Solid walls at the edges
    if (vL.x < 0.0) L = -C.x;
    if (vR.x > 1.0) R = -C.x;
    if (vT.y > 1.0) T = -C.y;
    if (vB.y < 0.0) B = -C.y;
    gl_FragColor = vec4(0.5 * (R - L + T - B), 0.0, 0.0, 1.0);
  }
`

const curlShader = /* glsl */ `
  uniform sampler2D uVelocity;
  varying vec2 vL;
  varying vec2 vR;
  varying vec2 vT;
  varying vec2 vB;
  void main() {
    float L = texture2D(uVelocity, vL).y;
    float R = texture2D(uVelocity, vR).y;
    float T = texture2D(uVelocity, vT).x;
    float B = texture2D(uVelocity, vB).x;
    gl_FragColor = vec4(0.5 * (R - L - T + B), 0.0, 0.0, 1.0);
  }
`

const vorticityShader = /* glsl */ `
  uniform sampler2D uVelocity;
  uniform sampler2D uCurl;
  uniform float curl;
  uniform float dt;
  varying vec2 vUv;
  varying vec2 vL;
  varying vec2 vR;
  varying vec2 vT;
  varying vec2 vB;
  void main() {
    float L = texture2D(uCurl, vL).x;
    float R = texture2D(uCurl, vR).x;
    float T = texture2D(uCurl, vT).x;
    float B = texture2D(uCurl, vB).x;
    float C = texture2D(uCurl, vUv).x;
    vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
    force /= length(force) + 0.0001;
    force *= curl * C;
    force.y *= -1.0;
    vec2 velocity = texture2D(uVelocity, vUv).xy + force * dt;
    gl_FragColor = vec4(clamp(velocity, -1000.0, 1000.0), 0.0, 1.0);
  }
`

const pressureShader = /* glsl */ `
  uniform sampler2D uPressure;
  uniform sampler2D uDivergence;
  varying vec2 vUv;
  varying vec2 vL;
  varying vec2 vR;
  varying vec2 vT;
  varying vec2 vB;
  void main() {
    float L = texture2D(uPressure, vL).x;
    float R = texture2D(uPressure, vR).x;
    float T = texture2D(uPressure, vT).x;
    float B = texture2D(uPressure, vB).x;
    float divergence = texture2D(uDivergence, vUv).x;
    gl_FragColor = vec4((L + R + B + T - divergence) * 0.25, 0.0, 0.0, 1.0);
  }
`

const gradientSubtractShader = /* glsl */ `
  uniform sampler2D uPressure;
  uniform sampler2D uVelocity;
  varying vec2 vUv;
  varying vec2 vL;
  varying vec2 vR;
  varying vec2 vT;
  varying vec2 vB;
  void main() {
    float L = texture2D(uPressure, vL).x;
    float R = texture2D(uPressure, vR).x;
    float T = texture2D(uPressure, vT).x;
    float B = texture2D(uPressure, vB).x;
    vec2 velocity = texture2D(uVelocity, vUv).xy - vec2(R - L, T - B);
    gl_FragColor = vec4(velocity, 0.0, 1.0);
  }
`

const scaleShader = /* glsl */ `
  uniform sampler2D uTexture;
  uniform float value;
  varying vec2 vUv;
  void main() {
    gl_FragColor = value * texture2D(uTexture, vUv);
  }
`

function makeTarget(width: number, height: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    depthBuffer: false,
    stencilBuffer: false,
  })
}

class DoubleTarget {
  read: THREE.WebGLRenderTarget
  write: THREE.WebGLRenderTarget
  readonly texelSize: THREE.Vector2
  readonly width: number
  readonly height: number

  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.read = makeTarget(width, height)
    this.write = makeTarget(width, height)
    this.texelSize = new THREE.Vector2(1 / width, 1 / height)
  }

  swap(): void {
    const t = this.read
    this.read = this.write
    this.write = t
  }

  dispose(): void {
    this.read.dispose()
    this.write.dispose()
  }
}

function material(fragmentShader: string, uniforms: Record<string, THREE.IUniform>) {
  return new THREE.ShaderMaterial({
    vertexShader: baseVertex,
    fragmentShader,
    uniforms: { texelSize: { value: new THREE.Vector2() }, ...uniforms },
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  })
}

export class FluidSim {
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private readonly quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>

  private readonly splatMat = material(splatShader, {
    uTarget: { value: null },
    aspectRatio: { value: 1 },
    color: { value: new THREE.Vector3() },
    point: { value: new THREE.Vector2() },
    radius: { value: 0.003 },
  })
  private readonly advectionMat = material(advectionShader, {
    uVelocity: { value: null },
    uSource: { value: null },
    velocityTexelSize: { value: new THREE.Vector2() },
    dt: { value: 0 },
    dissipation: { value: 0 },
  })
  private readonly divergenceMat = material(divergenceShader, { uVelocity: { value: null } })
  private readonly curlMat = material(curlShader, { uVelocity: { value: null } })
  private readonly vorticityMat = material(vorticityShader, {
    uVelocity: { value: null },
    uCurl: { value: null },
    curl: { value: 0 },
    dt: { value: 0 },
  })
  private readonly pressureMat = material(pressureShader, {
    uPressure: { value: null },
    uDivergence: { value: null },
  })
  private readonly gradientMat = material(gradientSubtractShader, {
    uPressure: { value: null },
    uVelocity: { value: null },
  })
  private readonly scaleMat = material(scaleShader, {
    uTexture: { value: null },
    value: { value: 1 },
  })

  private velocity: DoubleTarget
  private dyeTargets: DoubleTarget
  private pressure: DoubleTarget
  private divergence: THREE.WebGLRenderTarget
  private curlTarget: THREE.WebGLRenderTarget
  private aspect = 1

  private readonly renderer: THREE.WebGLRenderer
  settings: FluidSettings

  constructor(renderer: THREE.WebGLRenderer, settings: FluidSettings, aspect: number) {
    this.renderer = renderer
    this.settings = settings
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.splatMat)
    this.quad.frustumCulled = false
    this.scene.add(this.quad)
    this.aspect = aspect
    const [sw, sh] = gridSize(settings.simResolution, aspect)
    const [dw, dh] = gridSize(settings.dyeResolution, aspect)
    this.velocity = new DoubleTarget(sw, sh)
    this.pressure = new DoubleTarget(sw, sh)
    this.divergence = makeTarget(sw, sh)
    this.curlTarget = makeTarget(sw, sh)
    this.dyeTargets = new DoubleTarget(dw, dh)
  }

  /** The dye to display. Changes every step, so read it after step(). */
  get dye(): THREE.Texture {
    return this.dyeTargets.read.texture
  }

  get dyeTexelSize(): THREE.Vector2 {
    return this.dyeTargets.texelSize
  }

  /** Rebuilds the grids for a new screen shape or quality. The fluid starts over. */
  resize(aspect: number, settings: FluidSettings = this.settings): void {
    const [sw, sh] = gridSize(settings.simResolution, aspect)
    const [dw, dh] = gridSize(settings.dyeResolution, aspect)
    this.settings = settings
    this.aspect = aspect
    if (sw !== this.velocity.width || sh !== this.velocity.height) {
      this.velocity.dispose()
      this.pressure.dispose()
      this.divergence.dispose()
      this.curlTarget.dispose()
      this.velocity = new DoubleTarget(sw, sh)
      this.pressure = new DoubleTarget(sw, sh)
      this.divergence = makeTarget(sw, sh)
      this.curlTarget = makeTarget(sw, sh)
    }
    if (dw !== this.dyeTargets.width || dh !== this.dyeTargets.height) {
      this.dyeTargets.dispose()
      this.dyeTargets = new DoubleTarget(dw, dh)
    }
  }

  /**
   * Adds a push of velocity and a puff of dye. `x`, `y` are 0–1 screen coordinates (y up),
   * `dx`, `dy` the push in grid cells per second, `color` linear RGB dye (can exceed 1).
   * `radius` is in screen heights squared, about 0.002 for a small puff, 0.01 for a big one.
   */
  splat(x: number, y: number, dx: number, dy: number, color: THREE.Color, radius: number): void {
    const u = this.splatMat.uniforms
    u.point.value.set(x, y)
    u.aspectRatio.value = this.aspect
    u.radius.value = this.aspect > 1 ? radius * this.aspect : radius

    u.uTarget.value = this.velocity.read.texture
    u.color.value.set(dx, dy, 0)
    this.pass(this.splatMat, this.velocity.write, this.velocity.texelSize)
    this.velocity.swap()

    u.uTarget.value = this.dyeTargets.read.texture
    u.color.value.set(color.r, color.g, color.b)
    this.pass(this.splatMat, this.dyeTargets.write, this.dyeTargets.texelSize)
    this.dyeTargets.swap()
  }

  step(dt: number): void {
    const s = this.settings
    const vTexel = this.velocity.texelSize

    this.curlMat.uniforms.uVelocity.value = this.velocity.read.texture
    this.pass(this.curlMat, this.curlTarget, vTexel)

    const vort = this.vorticityMat.uniforms
    vort.uVelocity.value = this.velocity.read.texture
    vort.uCurl.value = this.curlTarget.texture
    vort.curl.value = s.curl
    vort.dt.value = dt
    this.pass(this.vorticityMat, this.velocity.write, vTexel)
    this.velocity.swap()

    this.divergenceMat.uniforms.uVelocity.value = this.velocity.read.texture
    this.pass(this.divergenceMat, this.divergence, vTexel)

    this.scaleMat.uniforms.uTexture.value = this.pressure.read.texture
    this.scaleMat.uniforms.value.value = s.pressureKeep
    this.pass(this.scaleMat, this.pressure.write, vTexel)
    this.pressure.swap()

    const pu = this.pressureMat.uniforms
    pu.uDivergence.value = this.divergence.texture
    for (let i = 0; i < s.pressureIterations; i++) {
      pu.uPressure.value = this.pressure.read.texture
      this.pass(this.pressureMat, this.pressure.write, vTexel)
      this.pressure.swap()
    }

    const gu = this.gradientMat.uniforms
    gu.uPressure.value = this.pressure.read.texture
    gu.uVelocity.value = this.velocity.read.texture
    this.pass(this.gradientMat, this.velocity.write, vTexel)
    this.velocity.swap()

    const au = this.advectionMat.uniforms
    au.velocityTexelSize.value.copy(vTexel)
    au.dt.value = dt
    au.uVelocity.value = this.velocity.read.texture
    au.uSource.value = this.velocity.read.texture
    au.dissipation.value = s.velocityDissipation
    this.pass(this.advectionMat, this.velocity.write, vTexel)
    this.velocity.swap()

    au.uVelocity.value = this.velocity.read.texture
    au.uSource.value = this.dyeTargets.read.texture
    au.dissipation.value = s.densityDissipation
    this.pass(this.advectionMat, this.dyeTargets.write, this.dyeTargets.texelSize)
    this.dyeTargets.swap()
  }

  dispose(): void {
    this.velocity.dispose()
    this.pressure.dispose()
    this.dyeTargets.dispose()
    this.divergence.dispose()
    this.curlTarget.dispose()
    this.quad.geometry.dispose()
    for (const m of [
      this.splatMat,
      this.advectionMat,
      this.divergenceMat,
      this.curlMat,
      this.vorticityMat,
      this.pressureMat,
      this.gradientMat,
      this.scaleMat,
    ])
      m.dispose()
  }

  private pass(
    mat: THREE.ShaderMaterial,
    target: THREE.WebGLRenderTarget,
    texelSize: THREE.Vector2
  ): void {
    mat.uniforms.texelSize.value.copy(texelSize)
    this.quad.material = mat
    this.renderer.setRenderTarget(target)
    this.renderer.render(this.scene, this.camera)
  }
}
