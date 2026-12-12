import { useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { useVisualiserStore } from '@/stores/visualiserStore'

interface ButterchurnTextureProps {
  canvas: HTMLCanvasElement
}

export function ButterchurnTexture({ canvas }: ButterchurnTextureProps) {
  const textureRef = useRef<THREE.CanvasTexture | null>(null)
  const materialRef = useRef<THREE.MeshBasicMaterial>(null)

  useFrame(() => {
    if (textureRef.current) {
      textureRef.current.needsUpdate = true
    }
    if (materialRef.current) {
      // Read imperatively: a subscription here would re-render on every fade frame
      materialRef.current.opacity = useVisualiserStore.getState().presetsOpacity
    }
  })

  return (
    <mesh position={[0, 0, -5]} scale={[25, 25, 1]}>
      <planeGeometry />
      <meshBasicMaterial ref={materialRef} transparent depthTest={false} opacity={0}>
        <canvasTexture
          ref={textureRef}
          attach="map"
          args={[canvas]}
          colorSpace={THREE.SRGBColorSpace}
        />
      </meshBasicMaterial>
    </mesh>
  )
}
