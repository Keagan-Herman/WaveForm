import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { useReducedMotion } from 'framer-motion'
import * as THREE from 'three'
import { useVisualiserStore } from '@/stores/visualiserStore'
import { usePlayerStore } from '@/stores/playerStore'
import type { AlbumColour } from '@/hooks/useAlbumColour'
import { SONG_SLOTS, type SongRecord } from '@/lib/songRecord'
import { BUILDINGS, SKYLINE, createSkyline, syncSkyline, type SkylineCity } from '@/lib/songSkyline'
import { sampleSong } from './build/sampleSong'

/**
 * Skyline: the song builds a city along a street, left to right. Each stretch of the song is a
 * lot with a row of buildings, back to front; the back row listens to the bass and the front
 * row to the treble, so loud passages raise towers and quiet ones low blocks. Beats put antennas
 * on the rooftops and bright, busy sound lights more windows. When the song ends, the view drops
 * low and flies slowly along the finished city.
 *
 * Heights are worked out on the CPU a lot at a time (lib/songSkyline.ts) and copied into small
 * instance buffers; the shaders raise each building as playback reaches it and draw its windows.
 * Skipping back hides what was built later; skipping ahead builds the skipped part quietly from
 * the track's own seed.
 */

const CONFIG = {
  /** The street's length in world units, and the space between rows */
  WIDTH: 16,
  ROW_DEPTH: 0.7,
  /** Height of the tallest possible tower */
  MAX_HEIGHT: 3.4,
  /** Antenna length at its longest, and its thickness */
  ANTENNA: 0.9,
  ANTENNA_WIDTH: 0.028,
  /** Slots a building takes to rise, and to lose the glow of being new */
  GROW_SLOTS: 2,
  FRESH_SLOTS: 10,
  /** Window grid in world units, across and up */
  WINDOW: [0.05, 0.075] as [number, number],
  /** Framing while it builds: close on the newest lot at first, the whole street by the end */
  START_ZOOM: 2,
  POSITION: [0, -2.1, -1.5] as [number, number, number],
  TILT: 0.3,
  /** The flyover once the song ends: zoom, lower tilt, how far along the street, and speed */
  FLY_ZOOM: 2.3,
  FLY_TILT: 0.14,
  FLY_RANGE: 0.42,
  FLY_RATE: 0.045,
  FLY_YAW: 0.18,
  FLY_BLEND_S: 3,
  FADE_IN_S: 1,
}

/** Cities kept per recording, so leaving the mode and coming back keeps what was built */
const cities = new WeakMap<SongRecord, SkylineCity>()
function cityFor(record: SongRecord): SkylineCity {
  let city = cities.get(record)
  if (!city) {
    city = createSkyline(record.seed)
    cities.set(record, city)
  }
  return city
}

const hashGlsl = /* glsl */ `
  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }
`

const buildingVertex = /* glsl */ `
  attribute float aHeight;
  attribute float aBirth;
  attribute float aLit;
  attribute float aSeed;
  uniform float uSlot;
  uniform float uGrow;
  uniform float uFresh;
  uniform float uMax;
  varying vec3 vLocal;
  varying vec3 vNormal;
  varying float vLit;
  varying float vSeed;
  varying float vShow;
  varying float vFresh;
  varying float vAlong;

  void main() {
    float g = clamp((uSlot - aBirth) / uGrow, 0.0, 1.0);
    g = g * g * (3.0 - 2.0 * g);
    vShow = step(0.0001, g) * step(0.0001, aHeight);
    float h = aHeight * uMax * g;
    vec3 p = position;
    p.y *= h;
    // Size of this building, so the windows keep the same spacing on every face
    vec2 size = vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[2].xyz));
    vLocal = vec3(position.x * size.x, p.y, position.z * size.y);
    vNormal = normal;
    vLit = aLit;
    vSeed = aSeed;
    vFresh = 1.0 - clamp((uSlot - aBirth) / uFresh, 0.0, 1.0);
    vec4 world = modelMatrix * instanceMatrix * vec4(p, 1.0);
    vAlong = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).z;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`

const buildingFragment = /* glsl */ `
  uniform vec3 uBody;
  uniform vec3 uRoof;
  uniform vec3 uWindow;
  uniform vec3 uAccent;
  uniform vec2 uCell;
  uniform float uMax;
  uniform float uTime;
  uniform float uPulse;
  uniform float uOpacity;
  uniform float uRows;
  varying vec3 vLocal;
  varying vec3 vNormal;
  varying float vLit;
  varying float vSeed;
  varying float vShow;
  varying float vFresh;
  varying float vAlong;
  ${hashGlsl}

  void main() {
    if (vShow < 0.5) discard;
    vec3 n = normalize(vNormal);
    float up = clamp(vLocal.y / uMax, 0.0, 1.0);
    // Fixed light from the front left, darker low down, as if lit by the street at night
    float side = 0.5 + 0.3 * n.z - 0.15 * n.x;
    vec3 colour = uBody * side * (0.45 + 0.75 * up);

    // Windows, worked out everywhere so the blur below has smooth derivatives, then kept to
    // the walls above the ground floor
    float u = abs(n.x) > 0.5 ? vLocal.z : vLocal.x;
    vec2 g = vec2(u + 8.0, vLocal.y) / uCell;
    vec2 cell = floor(g);
    vec2 f = fract(g);
    float blur = smoothstep(0.35, 0.75, max(fwidth(g.x), fwidth(g.y)));
    float pane = step(0.22, f.x) * step(f.x, 0.78) * step(0.25, f.y) * step(f.y, 0.75);
    float h = hash(cell + vec2(vSeed * 13.7, n.x * 3.1 + n.z * 5.3));
    float on = step(h, vLit);
    float flicker = 0.85 + 0.15 * sin(uTime * 2.3 + h * 40.0);
    vec3 lamp = mix(uWindow, uAccent, step(0.82, fract(h * 7.3)));
    vec3 lit = lamp * flicker * (1.0 + uPulse * 0.7);
    // Far away the panes are smaller than a pixel: show their average glow instead
    float wall = step(n.y, 0.5) * step(0.1, vLocal.y);
    colour = mix(colour, lit, wall * mix(pane * on, vLit * 0.22, blur));
    colour = mix(colour, uRoof, step(0.5, n.y));

    // A new building glows in the accent colour as it rises
    colour += uAccent * vFresh * 0.45;
    // Back rows sink into the night
    float depth = clamp((vAlong + uRows) / (2.0 * uRows), 0.0, 1.0);
    colour *= mix(0.55, 1.0, depth);
    gl_FragColor = vec4(colour, uOpacity);
  }
`

const antennaVertex = /* glsl */ `
  attribute float aLength;
  attribute float aBase;
  attribute float aBirth;
  uniform float uSlot;
  uniform float uGrow;
  uniform float uMax;
  uniform float uAntenna;
  varying float vUp;
  varying float vShow;
  varying float vPhase;

  void main() {
    float building = clamp((uSlot - aBirth) / uGrow, 0.0, 1.0);
    building = building * building * (3.0 - 2.0 * building);
    float mast = clamp((uSlot - aBirth - uGrow) / uGrow, 0.0, 1.0);
    vShow = step(0.0001, mast) * step(0.0001, aLength);
    vec3 p = position;
    p.y = aBase * uMax * building + position.y * aLength * uAntenna * mast;
    vUp = position.y;
    vPhase = aBirth * 0.37;
    gl_Position = projectionMatrix * viewMatrix * modelMatrix * instanceMatrix * vec4(p, 1.0);
  }
`

const antennaFragment = /* glsl */ `
  uniform vec3 uMast;
  uniform vec3 uLight;
  uniform float uTime;
  uniform float uPulse;
  uniform float uOpacity;
  varying float vUp;
  varying float vShow;
  varying float vPhase;

  void main() {
    if (vShow < 0.5) discard;
    float tip = step(0.86, vUp);
    float blink = 0.35 + 0.65 * step(0.5, fract(uTime * 0.7 + vPhase));
    vec3 colour = mix(uMast, uLight * (blink + uPulse), tip);
    gl_FragColor = vec4(colour, uOpacity);
  }
`

const groundFragment = /* glsl */ `
  uniform vec3 uGround;
  uniform vec3 uAccent;
  uniform float uHead;
  uniform float uOpacity;
  varying vec2 vUv;

  void main() {
    // Built street is lit, the rest is dark; the newest lot glows
    float built = step(vUv.x, uHead);
    float head = exp(-abs(vUv.x - uHead) * 60.0);
    float edge = smoothstep(0.0, 0.15, vUv.y) * smoothstep(1.0, 0.7, vUv.y);
    vec3 colour = uGround * (0.4 + 0.6 * built) + uAccent * head * 0.5;
    gl_FragColor = vec4(colour, uOpacity * edge * (0.5 + 0.5 * built));
  }
`

const groundVertex = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

const ROWS = SKYLINE.ROWS
const LOT_WIDTH = CONFIG.WIDTH / SKYLINE.LOTS

function rowZ(z: number): number {
  return (z - (ROWS - 1) / 2) * CONFIG.ROW_DEPTH
}

export function SongSkyline({ accent }: { accent: AlbumColour }) {
  const trackId = usePlayerStore(state => state.currentTrack?.id ?? null)
  const reducedMotion = useReducedMotion() ?? false
  const groupRef = useRef<THREE.Group>(null)
  const live = useRef({
    record: null as SongRecord | null,
    fade: 0,
    slot: 0,
    progress: 0,
    pulse: 0,
    fly: 0,
    flyClock: 0,
  })

  const buildings = useMemo(() => {
    const geometry = new THREE.BoxGeometry(1, 1, 1)
    geometry.translate(0, 0.5, 0)
    geometry.setAttribute(
      'aHeight',
      new THREE.InstancedBufferAttribute(new Float32Array(BUILDINGS), 1)
    )
    geometry.setAttribute(
      'aLit',
      new THREE.InstancedBufferAttribute(new Float32Array(BUILDINGS), 1)
    )
    geometry.setAttribute(
      'aBirth',
      new THREE.InstancedBufferAttribute(new Float32Array(BUILDINGS), 1)
    )
    const seeds = new Float32Array(BUILDINGS).map((_, i) => (i * 0.6180339887) % 1)
    geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1))
    const material = new THREE.ShaderMaterial({
      vertexShader: buildingVertex,
      fragmentShader: buildingFragment,
      transparent: true,
      uniforms: {
        uSlot: { value: 0 },
        uGrow: { value: CONFIG.GROW_SLOTS },
        uFresh: { value: CONFIG.FRESH_SLOTS },
        uMax: { value: CONFIG.MAX_HEIGHT },
        uCell: { value: new THREE.Vector2(...CONFIG.WINDOW) },
        uRows: { value: (ROWS / 2) * CONFIG.ROW_DEPTH },
        uBody: { value: new THREE.Color() },
        uRoof: { value: new THREE.Color() },
        uWindow: { value: new THREE.Color() },
        uAccent: { value: new THREE.Color() },
        uTime: { value: 0 },
        uPulse: { value: 0 },
        uOpacity: { value: 0 },
      },
    })
    const mesh = new THREE.InstancedMesh(geometry, material, BUILDINGS)
    mesh.frustumCulled = false
    mesh.raycast = () => {}
    return mesh
  }, [])

  const antennas = useMemo(() => {
    const geometry = new THREE.BoxGeometry(1, 1, 1)
    geometry.translate(0, 0.5, 0)
    for (const name of ['aLength', 'aBase', 'aBirth']) {
      geometry.setAttribute(
        name,
        new THREE.InstancedBufferAttribute(new Float32Array(SKYLINE.LOTS), 1)
      )
    }
    const material = new THREE.ShaderMaterial({
      vertexShader: antennaVertex,
      fragmentShader: antennaFragment,
      transparent: true,
      uniforms: {
        uSlot: { value: 0 },
        uGrow: { value: CONFIG.GROW_SLOTS },
        uMax: { value: CONFIG.MAX_HEIGHT },
        uAntenna: { value: CONFIG.ANTENNA },
        uMast: { value: new THREE.Color() },
        uLight: { value: new THREE.Color() },
        uTime: { value: 0 },
        uPulse: { value: 0 },
        uOpacity: { value: 0 },
      },
    })
    const mesh = new THREE.InstancedMesh(geometry, material, SKYLINE.LOTS)
    mesh.frustumCulled = false
    mesh.raycast = () => {}
    return mesh
  }, [])

  const ground = useMemo(() => {
    const geometry = new THREE.PlaneGeometry(CONFIG.WIDTH + 1, ROWS * CONFIG.ROW_DEPTH + 1.2)
    geometry.rotateX(-Math.PI / 2)
    const material = new THREE.ShaderMaterial({
      vertexShader: groundVertex,
      fragmentShader: groundFragment,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uGround: { value: new THREE.Color() },
        uAccent: { value: new THREE.Color() },
        uHead: { value: 0 },
        uOpacity: { value: 0 },
      },
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.raycast = () => {}
    mesh.renderOrder = -1
    return mesh
  }, [])

  useEffect(
    () => () => {
      for (const mesh of [buildings, antennas, ground]) {
        mesh.geometry.dispose()
        ;(mesh.material as THREE.Material).dispose()
      }
    },
    [buildings, antennas, ground]
  )

  const colours = useMemo(() => {
    const a = new THREE.Color(accent.swatches[0] ?? accent.hex)
    const b = new THREE.Color(accent.swatches[1] ?? accent.swatches[0] ?? accent.hex)
    const night = new THREE.Color(0.05, 0.06, 0.09)
    return {
      body: night.clone().lerp(b, 0.25),
      roof: night.clone().lerp(b, 0.12),
      window: new THREE.Color(1, 0.86, 0.6).lerp(a, 0.15),
      accent: a.clone(),
      mast: night.clone().lerp(b, 0.4),
      light: a.clone().lerp(new THREE.Color(1, 0.2, 0.2), 0.5),
      ground: night.clone().lerp(b, 0.18),
    }
  }, [accent.swatches, accent.hex])

  const placeAntennas = (city: SkylineCity) => {
    const m = new THREE.Matrix4()
    const base = antennas.geometry.getAttribute('aBase') as THREE.InstancedBufferAttribute
    const birth = antennas.geometry.getAttribute('aBirth') as THREE.InstancedBufferAttribute
    const length = antennas.geometry.getAttribute('aLength') as THREE.InstancedBufferAttribute
    for (let lot = 0; lot < SKYLINE.LOTS; lot++) {
      const i = city.antennaAt[lot]
      m.makeScale(CONFIG.ANTENNA_WIDTH, 1, CONFIG.ANTENNA_WIDTH)
      m.setPosition((city.x[i] - 0.5) * CONFIG.WIDTH, 0, rowZ(city.z[i]))
      antennas.setMatrixAt(lot, m)
      base.array[lot] = city.height[i]
      birth.array[lot] = city.birth[i]
      length.array[lot] = city.antenna[lot]
    }
    antennas.instanceMatrix.needsUpdate = true
    base.needsUpdate = true
    birth.needsUpdate = true
    length.needsUpdate = true
  }

  const placeBuildings = (city: SkylineCity) => {
    const m = new THREE.Matrix4()
    for (let i = 0; i < BUILDINGS; i++) {
      m.makeScale(city.width[i] * LOT_WIDTH, 1, city.depth[i] * CONFIG.ROW_DEPTH)
      m.setPosition((city.x[i] - 0.5) * CONFIG.WIDTH, 0, rowZ(city.z[i]))
      buildings.setMatrixAt(i, m)
    }
    buildings.instanceMatrix.needsUpdate = true
    const birth = buildings.geometry.getAttribute('aBirth') as THREE.InstancedBufferAttribute
    ;(birth.array as Float32Array).set(city.birth)
    birth.needsUpdate = true
  }

  const copyHeights = (city: SkylineCity) => {
    const height = buildings.geometry.getAttribute('aHeight') as THREE.InstancedBufferAttribute
    const lit = buildings.geometry.getAttribute('aLit') as THREE.InstancedBufferAttribute
    ;(height.array as Float32Array).set(city.height)
    ;(lit.array as Float32Array).set(city.lit)
    height.needsUpdate = true
    lit.needsUpdate = true
    placeAntennas(city)
  }

  useFrame(({ clock }, delta) => {
    const group = groupRef.current
    if (!group) return
    const dt = Math.min(Math.max(delta, 0), 0.1)
    const s = live.current
    const { songSkylineOpacity, beat, beatConfidence } = useVisualiserStore.getState()

    const sample = sampleSong(trackId)
    if (sample) {
      const city = cityFor(sample.record)
      if (s.record !== sample.record) {
        // A new track starts a new city on an empty street
        s.record = sample.record
        s.fade = 0
        s.fly = 0
        placeBuildings(city)
        copyHeights(city)
      }
      const ended = sample.progress >= 0.9999
      s.progress = sample.progress
      // Past the end, let the last lot finish rising
      s.slot = ended ? SONG_SLOTS + CONFIG.GROW_SLOTS * 2 : sample.progress * SONG_SLOTS
      if (syncSkyline(sample.record, city, Math.floor(sample.progress * SONG_SLOTS))) {
        copyHeights(city)
      }
      // Fly along the finished city once the song is over; come back if it plays again
      const flyTarget = ended && !reducedMotion ? 1 : 0
      s.fly += (flyTarget - s.fly) * Math.min(1, dt / CONFIG.FLY_BLEND_S) * 3
      if (s.fly > 0.001) s.flyClock += dt
      else s.flyClock = 0
    }
    s.fade = Math.min(1, s.fade + dt / CONFIG.FADE_IN_S)

    // While building: close on the newest lot at first, the whole street by the end
    const p = Math.min(1, s.progress)
    const ease = p * p * (3 - 2 * p)
    const buildZoom = CONFIG.START_ZOOM + (1 - CONFIG.START_ZOOM) * ease
    const headX = (p - 0.5) * CONFIG.WIDTH
    const buildFocus = headX * (1 - ease)
    // Flyover: low and close, drifting along the street and back
    const swing = Math.sin(s.flyClock * CONFIG.FLY_RATE * Math.PI * 2 - Math.PI / 2)
    const flyFocus = swing * CONFIG.FLY_RANGE * CONFIG.WIDTH
    const f = s.fly * s.fly * (3 - 2 * s.fly)
    const zoom = buildZoom + (CONFIG.FLY_ZOOM - buildZoom) * f
    const focus = buildFocus + (flyFocus - buildFocus) * f
    const tilt = CONFIG.TILT + (CONFIG.FLY_TILT - CONFIG.TILT) * f

    group.scale.setScalar(zoom)
    group.position.set(CONFIG.POSITION[0] - focus * zoom, CONFIG.POSITION[1], CONFIG.POSITION[2])
    group.rotation.set(
      tilt,
      f * Math.cos(s.flyClock * CONFIG.FLY_RATE * Math.PI * 2) * CONFIG.FLY_YAW,
      0
    )

    const target = beat && !reducedMotion ? 0.8 * (0.5 + 0.5 * beatConfidence) : 0
    s.pulse += (target - s.pulse) * Math.min(1, dt * (target > s.pulse ? 30 : 6))

    const opacity = songSkylineOpacity * s.fade
    const time = clock.elapsedTime
    const bu = (buildings.material as THREE.ShaderMaterial).uniforms
    bu.uSlot.value = s.slot
    bu.uTime.value = time
    bu.uPulse.value = s.pulse
    bu.uOpacity.value = opacity
    bu.uBody.value.copy(colours.body)
    bu.uRoof.value.copy(colours.roof)
    bu.uWindow.value.copy(colours.window)
    bu.uAccent.value.copy(colours.accent)
    const au = (antennas.material as THREE.ShaderMaterial).uniforms
    au.uSlot.value = s.slot
    au.uTime.value = time
    au.uPulse.value = s.pulse
    au.uOpacity.value = opacity
    au.uMast.value.copy(colours.mast)
    au.uLight.value.copy(colours.light)
    const gu = (ground.material as THREE.ShaderMaterial).uniforms
    gu.uHead.value = Math.min(1, s.slot / SONG_SLOTS)
    gu.uOpacity.value = opacity
    gu.uGround.value.copy(colours.ground)
    gu.uAccent.value.copy(colours.accent)
  })

  return (
    <group ref={groupRef}>
      <primitive object={ground} />
      <primitive object={buildings} />
      <primitive object={antennas} />
    </group>
  )
}
