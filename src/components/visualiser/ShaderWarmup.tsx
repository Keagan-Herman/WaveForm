import { useEffect, useRef, useState } from 'react'
import { useThree } from '@react-three/fiber'
import type * as THREE from 'three'
import type { AlbumColour } from '@/hooks/useAlbumColour'
import { EmberFlow } from './EmberFlow'
import { AudioOrb } from './AudioOrb'
import { AudioTerrain } from './AudioTerrain'
import { ParticleCrown } from './ParticleCrown'
import { ParticleField } from '../library/ParticleField'
import { Ridgelines } from './Ridgelines'
import { SpectrogramFlyover } from './SpectrogramFlyover'
import { WaveformTunnel } from './WaveformTunnel'
import { AlbumDissolve } from './AlbumDissolve'

/**
 * Compiles the shaders of every scene layer when the visualiser opens, so the first fade into
 * a layer does not stall while the GPU driver compiles its program.
 *
 * Layers only mount when they start to fade in, which is exactly when a compile hitch shows.
 * This mounts one hidden copy of each layer, asks three.js to compile them in the background
 * (compileAsync uses KHR_parallel_shader_compile where the browser has it), and unmounts the
 * copies once their programs are ready. three.js keys programs by shader source and settings,
 * so the real layers reuse the compiled programs later.
 *
 * Fluid and Attractor are left out: their simulations would start running in the hidden copy
 * (Attractor's at up to a million particles), and their passes are small programs that
 * compile quickly on first use.
 *
 * The copies are never drawn: the group is invisible, so their geometry is never uploaded.
 * dispose={null} stops React Three Fiber disposing the copies' materials on unmount, because
 * disposing the last material that uses a program also deletes the program.
 */
export function ShaderWarmup({ accent }: { accent: AlbumColour }) {
  const gl = useThree(state => state.gl)
  const scene = useThree(state => state.scene)
  const camera = useThree(state => state.camera)
  const groupRef = useRef<THREE.Group>(null)
  const [done, setDone] = useState(false)

  useEffect(() => {
    const group = groupRef.current
    if (done || !group) return
    let cancelled = false
    const finish = () => {
      if (cancelled) return
      group.traverse(object => {
        const geometry = (object as THREE.Mesh).geometry
        if (geometry) geometry.dispose()
      })
      setDone(true)
    }
    // Lights come from the real scene, so the compiled programs match what it will draw
    gl.compileAsync(group, camera, scene).then(finish, finish)
    return () => {
      cancelled = true
    }
  }, [gl, scene, camera, done])

  if (done) return null

  return (
    <group ref={groupRef} visible={false} dispose={null}>
      <EmberFlow accent={accent} />
      <AudioOrb accent={accent} />
      <AudioTerrain accent={accent} />
      <ParticleCrown accent={accent} />
      <ParticleField
        color={accent.hex}
        accent={accent.palette.accent}
        secondary={accent.palette.secondary}
      />
      <Ridgelines accent={accent} />
      <SpectrogramFlyover accent={accent} />
      <WaveformTunnel accent={accent} />
      <AlbumDissolve accent={accent} />
    </group>
  )
}
