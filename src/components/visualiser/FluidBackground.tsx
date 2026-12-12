import { useRef, useEffect, useMemo } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { useVisualiserStore } from '@/stores/visualiserStore'
import { FBM_2D, SIMPLEX_NOISE_2D } from '@/utils/shaders'
import type { AlbumColour } from '@/hooks/useAlbumColour'

/**
 * FluidBackground: a dark nebula with a star field, drawn behind every scene.
 *
 * It used to run 5-octave FBM plus three more simplex calls for every pixel, every frame, at
 * full resolution, on a transparent plane that did not quite cover the screen. Now:
 * - The nebula is low-frequency, so it renders into a half-resolution target each frame.
 * - The stars never move (only their brightness follows the bass), so they are baked once
 *   at full resolution and again only when the canvas is resized.
 * - What reaches the screen is an opaque full-screen quad that reads those two textures.
 */

// Full-screen quad in clip space: a plane of size 2 spans -1..1 on both axes
const quadVertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

const nebulaFragmentShader = /* glsl */ `
  uniform float uTime;
  uniform float uBass;
  uniform vec3 uColor;
  uniform vec3 uSecondary;
  varying vec2 vUv;

  ${FBM_2D}

  void main() {
    vec2 uv = vUv;

    // Multi-octave fbm for deep space feel
    float n = fbm(uv * 2.0 + uTime * 0.05);
    n = n * 0.5 + 0.5;

    float d = snoise(uv * 12.0 - uTime * 0.4 + uBass * 1.5) * 0.5 + 0.5;

    // Deep space colors
    vec3 baseColor = uColor * 0.02;
    vec3 nebulaColor = mix(uColor, uSecondary, d) * 0.15;

    vec3 color = mix(baseColor, nebulaColor, n);
    color += uBass * 0.03 * uSecondary;

    gl_FragColor = vec4(color, 1.0);
  }
`

const starsFragmentShader = /* glsl */ `
  varying vec2 vUv;

  ${SIMPLEX_NOISE_2D}

  void main() {
    float stars = pow(abs(snoise(vUv * 50.0)), 20.0) * 0.5;
    stars += pow(abs(snoise(vUv * 80.0 + 10.0)), 30.0) * 0.8;
    gl_FragColor = vec4(stars, 0.0, 0.0, 1.0);
  }
`

const compositeFragmentShader = /* glsl */ `
  uniform sampler2D uNebula;
  uniform sampler2D uStars;
  uniform float uBass;
  uniform vec3 uSecondary;
  varying vec2 vUv;

  void main() {
    vec3 color = texture2D(uNebula, vUv).rgb;
    float stars = texture2D(uStars, vUv).r * (0.8 + uBass * 1.5);
    gl_FragColor = vec4(color + stars * uSecondary, 1.0);
  }
`

const TARGET_OPTIONS: THREE.RenderTargetOptions = {
  type: THREE.HalfFloatType, // the nebula sits at 2-15% brightness; 8 bits would band
  depthBuffer: false,
  stencilBuffer: false,
  magFilter: THREE.LinearFilter,
  minFilter: THREE.LinearFilter,
}

const noRaycast = () => null

interface FluidBackgroundProps {
  accent: AlbumColour
}

export function FluidBackground({ accent }: FluidBackgroundProps) {
  const size = useThree(state => state.size)
  const dpr = useThree(state => state.viewport.dpr)

  const width = Math.max(1, Math.floor(size.width * dpr))
  const height = Math.max(1, Math.floor(size.height * dpr))

  // Shared uniform objects: the composite pass reads the same bass and colour values.
  // Colours start black; the effect below applies the album's colours before the first frame.
  const shared = useMemo(
    () => ({
      uTime: { value: 0 },
      uBass: { value: 0 },
      uColor: { value: new THREE.Color(0, 0, 0) },
      // The cover's second colour, not a tint of the first, so two-colour covers show both
      uSecondary: { value: new THREE.Color(0, 0, 0) },
    }),
    []
  )

  // Offscreen passes: one quad geometry, a camera the shaders ignore, and two targets
  const passes = useMemo(() => {
    const geometry = new THREE.PlaneGeometry(2, 2)
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
    const u = shared

    const nebulaMaterial = new THREE.ShaderMaterial({
      vertexShader: quadVertexShader,
      fragmentShader: nebulaFragmentShader,
      uniforms: { uTime: u.uTime, uBass: u.uBass, uColor: u.uColor, uSecondary: u.uSecondary },
      depthTest: false,
      depthWrite: false,
    })
    const starsMaterial = new THREE.ShaderMaterial({
      vertexShader: quadVertexShader,
      fragmentShader: starsFragmentShader,
      depthTest: false,
      depthWrite: false,
    })

    const nebulaScene = new THREE.Scene()
    const nebulaQuad = new THREE.Mesh(geometry, nebulaMaterial)
    nebulaQuad.frustumCulled = false
    nebulaScene.add(nebulaQuad)

    const starsScene = new THREE.Scene()
    const starsQuad = new THREE.Mesh(geometry, starsMaterial)
    starsQuad.frustumCulled = false
    starsScene.add(starsQuad)

    const nebulaTarget = new THREE.WebGLRenderTarget(1, 1, TARGET_OPTIONS)
    const starsTarget = new THREE.WebGLRenderTarget(1, 1, TARGET_OPTIONS)

    return {
      geometry,
      camera,
      nebulaMaterial,
      starsMaterial,
      nebulaScene,
      starsScene,
      nebulaTarget,
      starsTarget,
    }
  }, [shared])

  const compositeUniforms = useMemo(
    () => ({
      uNebula: { value: passes.nebulaTarget.texture },
      uStars: { value: passes.starsTarget.texture },
      uBass: shared.uBass,
      uSecondary: shared.uSecondary,
    }),
    [passes, shared]
  )

  const starsDirty = useRef(true)

  // The passes and uniforms are GPU objects owned by this component and updated in place
  /* eslint-disable react-hooks/immutability */

  useEffect(() => {
    const halfWidth = Math.max(1, Math.floor(width / 2))
    const halfHeight = Math.max(1, Math.floor(height / 2))
    passes.nebulaTarget.setSize(halfWidth, halfHeight)
    passes.starsTarget.setSize(width, height)
    starsDirty.current = true
  }, [passes, width, height])

  useEffect(
    () => () => {
      passes.geometry.dispose()
      passes.nebulaMaterial.dispose()
      passes.starsMaterial.dispose()
      passes.nebulaTarget.dispose()
      passes.starsTarget.dispose()
    },
    [passes]
  )

  useEffect(() => {
    shared.uColor.value.set(accent.hex)
    shared.uSecondary.value.set(accent.swatches[1])
  }, [shared, accent.hex, accent.swatches])

  // Default priority, so this runs before the effect composer renders the main scene
  useFrame(state => {
    const { bassPower } = useVisualiserStore.getState()
    const u = shared
    u.uTime.value = state.clock.elapsedTime
    u.uBass.value = THREE.MathUtils.lerp(u.uBass.value, bassPower, 0.1)

    const gl = state.gl
    const previousTarget = gl.getRenderTarget()
    if (starsDirty.current) {
      gl.setRenderTarget(passes.starsTarget)
      gl.render(passes.starsScene, passes.camera)
      starsDirty.current = false
    }
    gl.setRenderTarget(passes.nebulaTarget)
    gl.render(passes.nebulaScene, passes.camera)
    gl.setRenderTarget(previousTarget)
  })

  return (
    // Drawn first, opaque, never depth-tested and never culled: it is the back wall
    <mesh renderOrder={-1000} frustumCulled={false} raycast={noRaycast}>
      <planeGeometry args={[2, 2]} />
      <shaderMaterial
        vertexShader={quadVertexShader}
        fragmentShader={compositeFragmentShader}
        uniforms={compositeUniforms}
        depthTest={false}
        depthWrite={false}
      />
    </mesh>
  )
}
