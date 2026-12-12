/**
 * visualiserStore.ts
 *
 * Zustand store for derived audio state that needs to cross the
 * canvas/React/R3F boundary.
 */

import { create } from 'zustand'
import {
  createJSONStorage,
  persist,
  subscribeWithSelector,
  type StateStorage,
} from 'zustand/middleware'

/**
 * localStorage wrapper that skips writes when the persisted slice has not changed.
 *
 * persist() serialises and writes on every set() call, and setAudioData() and the
 * scene manager call set() every frame. Without this, the app writes to localStorage
 * around 60 times a second even though the persisted settings almost never change.
 */
function createDedupedLocalStorage(): StateStorage {
  // Touch localStorage here so createJSONStorage disables persistence when it is unavailable.
  const storage = window.localStorage
  const lastWritten = new Map<string, string>()
  return {
    getItem: name => {
      const value = storage.getItem(name)
      if (value !== null) lastWritten.set(name, value)
      return value
    },
    setItem: (name, value) => {
      if (lastWritten.get(name) === value) return
      lastWritten.set(name, value)
      storage.setItem(name, value)
    },
    removeItem: name => {
      lastWritten.delete(name)
      storage.removeItem(name)
    },
  }
}

/** Every visual mode, in the order the mode button and auto-cycle step through them. */
export const VISUAL_LAYERS = [
  'Ambient',
  'Energy',
  'Minimal',
  'Presets',
  'Ember',
  'Ridgelines',
  'Flyover',
  'Tunnel',
  'Fluid',
  'Album',
  'Attractor',
  'Tree',
  'Landscape',
  'Skyline',
] as const
export type VisualLayer = (typeof VISUAL_LAYERS)[number]

/** Scene layers whose opacity the scene manager fades. Each has a <key>Opacity field. */
export type LayerKey =
  | 'orb'
  | 'terrain'
  | 'particles'
  | 'presets'
  | 'albumGravity'
  | 'emberFlow'
  | 'ridgelines'
  | 'flyover'
  | 'tunnel'
  | 'fluid'
  | 'albumDissolve'
  | 'attractor'
  | 'songTree'
  | 'songLandscape'
  | 'songSkyline'

const LAYER_OPACITY_FIELD = {
  orb: 'orbOpacity',
  terrain: 'terrainOpacity',
  particles: 'particlesOpacity',
  presets: 'presetsOpacity',
  albumGravity: 'albumGravityOpacity',
  emberFlow: 'emberFlowOpacity',
  ridgelines: 'ridgelinesOpacity',
  flyover: 'flyoverOpacity',
  tunnel: 'tunnelOpacity',
  fluid: 'fluidOpacity',
  albumDissolve: 'albumDissolveOpacity',
  attractor: 'attractorOpacity',
  songTree: 'songTreeOpacity',
  songLandscape: 'songLandscapeOpacity',
  songSkyline: 'songSkylineOpacity',
} as const satisfies Record<LayerKey, string>
type LayerOpacityField = (typeof LAYER_OPACITY_FIELD)[LayerKey]
export type QualityLevel = 'Low' | 'Medium' | 'Epic'

export interface ScenePresetSettings {
  orbOpacity: number
  bloomIntensity: number
  particlesOpacity: number
  terrainOpacity: number
  albumGravityOpacity: number
  bloomEnabled: boolean
  godRaysEnabled: boolean
  chromaticAberrationEnabled: boolean
  vignetteEnabled: boolean
  filmGrainEnabled: boolean
  dofEnabled: boolean
}

export type FxName =
  | 'bloom'
  | 'godRays'
  | 'chromaticAberration'
  | 'vignette'
  | 'filmGrain'
  | 'dof'
  | 'trails'
  | 'beatCamera'

export interface ScenePreset {
  id: string
  name: string
  settings: ScenePresetSettings
  createdAt: number
}

interface VisualiserStore {
  // Audio reactive state
  beat: boolean
  bassPower: number
  beatConfidence: number
  bpm: number
  midPower: number
  treblePower: number
  spectralFlux: number
  /** 0 (all low end) to 1 (all treble); moves slowly. Used to shift colours. */
  spectralCentroid: number

  // UI / Mode state
  visualLayer: VisualLayer
  isFullscreen: boolean
  quality: QualityLevel
  autoCycle: boolean
  isRecording: boolean
  showSettings: boolean

  // Layer Opacities (0-1)
  orbOpacity: number
  terrainOpacity: number
  particlesOpacity: number
  presetsOpacity: number
  albumGravityOpacity: number
  emberFlowOpacity: number
  ridgelinesOpacity: number
  flyoverOpacity: number
  tunnelOpacity: number
  fluidOpacity: number
  albumDissolveOpacity: number
  attractorOpacity: number
  songTreeOpacity: number
  songLandscapeOpacity: number
  songSkylineOpacity: number

  // Post-Processing
  bloomEnabled: boolean
  bloomIntensity: number
  godRaysEnabled: boolean
  chromaticAberrationEnabled: boolean
  vignetteEnabled: boolean
  filmGrainEnabled: boolean
  dofEnabled: boolean
  multisamplingEnabled: boolean
  /** Frame feedback: the last frame zooms out slightly and fades under the new one. */
  trailsEnabled: boolean
  /** The camera's field of view punches in on strong beats. */
  beatCameraEnabled: boolean

  // Scene presets
  presets: ScenePreset[]
  savePreset: (name: string) => void
  loadPreset: (id: string) => void
  deletePreset: (id: string) => void

  // Fullscreen UI toggles
  showNowPlaying: boolean
  toggleNowPlaying: () => void
  showShortcutsLegend: boolean
  toggleShortcutsLegend: () => void

  // Actions
  setBeat: (beat: boolean) => void
  setBassPower: (power: number) => void
  setBeatConfidence: (confidence: number) => void
  setBpm: (bpm: number) => void
  setAudioData: (data: {
    beat: boolean
    bassPower: number
    beatConfidence: number
    bpm: number
    midPower: number
    treblePower: number
    spectralFlux: number
    spectralCentroid?: number
  }) => void
  setVisualLayer: (layer: VisualLayer) => void
  cycleVisualLayer: () => void
  setIsFullscreen: (isFullscreen: boolean) => void
  toggleFullscreen: () => void
  setQuality: (quality: QualityLevel) => void
  setAutoCycle: (enabled: boolean) => void
  setIsRecording: (isRecording: boolean) => void
  setShowSettings: (show: boolean) => void
  autoDowngrade: () => void

  // Layer controls
  setLayerOpacity: (layer: LayerKey, opacity: number) => void
  setAllLayerOpacities: (opacities: Partial<Record<LayerKey, number>>) => void

  // FX controls
  setFxEnabled: (fx: FxName, enabled: boolean) => void
  setBloomIntensity: (intensity: number) => void
  setMultisamplingEnabled: (enabled: boolean) => void

  // Helper for backward compatibility
  isLowQuality: boolean
}

export const useVisualiserStore = create<VisualiserStore>()(
  subscribeWithSelector(
    persist(
      (set, get) => ({
        beat: false,
        bassPower: 0,
        beatConfidence: 0,
        bpm: 0,
        midPower: 0,
        treblePower: 0,
        spectralFlux: 0,
        spectralCentroid: 0.4,

        visualLayer: 'Ambient',
        isFullscreen: false,
        quality: 'Medium',
        autoCycle: false,
        isRecording: false,
        showSettings: false,
        isLowQuality: false,

        orbOpacity: 1,
        terrainOpacity: 1,
        particlesOpacity: 1,
        presetsOpacity: 0,
        albumGravityOpacity: 1,
        emberFlowOpacity: 0,
        ridgelinesOpacity: 0,
        flyoverOpacity: 0,
        tunnelOpacity: 0,
        fluidOpacity: 0,
        albumDissolveOpacity: 0,
        attractorOpacity: 0,
        songTreeOpacity: 0,
        songLandscapeOpacity: 0,
        songSkylineOpacity: 0,

        bloomEnabled: true,
        bloomIntensity: 1.5,
        godRaysEnabled: false,
        chromaticAberrationEnabled: false,
        vignetteEnabled: true,
        filmGrainEnabled: true,
        dofEnabled: false,
        // Now SMAA rather than MSAA, and cheap enough to be on by default
        multisamplingEnabled: true,
        trailsEnabled: true,
        beatCameraEnabled: true,

        presets: [],

        savePreset: name =>
          set(s => {
            const settings: ScenePresetSettings = {
              orbOpacity: s.orbOpacity,
              bloomIntensity: s.bloomIntensity,
              particlesOpacity: s.particlesOpacity,
              terrainOpacity: s.terrainOpacity,
              albumGravityOpacity: s.albumGravityOpacity,
              bloomEnabled: s.bloomEnabled,
              godRaysEnabled: s.godRaysEnabled,
              chromaticAberrationEnabled: s.chromaticAberrationEnabled,
              vignetteEnabled: s.vignetteEnabled,
              filmGrainEnabled: s.filmGrainEnabled,
              dofEnabled: s.dofEnabled,
            }
            const entry: ScenePreset = {
              id: crypto.randomUUID(),
              name,
              settings,
              createdAt: Date.now(),
            }
            const next = [...s.presets, entry]
            return { presets: next.length > 8 ? next.slice(-8) : next }
          }),

        loadPreset: id =>
          set(s => {
            const preset = s.presets.find(p => p.id === id)
            if (!preset) return s
            return { ...s, ...preset.settings }
          }),

        deletePreset: id => set(s => ({ presets: s.presets.filter(p => p.id !== id) })),

        showNowPlaying: true,
        toggleNowPlaying: () => set(s => ({ showNowPlaying: !s.showNowPlaying })),
        showShortcutsLegend: false,
        toggleShortcutsLegend: () => set(s => ({ showShortcutsLegend: !s.showShortcutsLegend })),

        setBeat: beat => set({ beat }),
        setBassPower: bassPower => set({ bassPower }),
        setBeatConfidence: beatConfidence => set({ beatConfidence }),
        setBpm: bpm => set({ bpm }),
        setAudioData: data => set(data),

        setVisualLayer: visualLayer => {
          // Legacy support: when switching layers, we might want to reset opacities
          // or keep them. For now, let's just update the label.
          set({ visualLayer })
        },
        cycleVisualLayer: () => {
          const current = get().visualLayer
          const nextIndex = (VISUAL_LAYERS.indexOf(current) + 1) % VISUAL_LAYERS.length
          set({ visualLayer: VISUAL_LAYERS[nextIndex] })
        },

        setIsFullscreen: isFullscreen => set({ isFullscreen }),
        toggleFullscreen: () => set(state => ({ isFullscreen: !state.isFullscreen })),

        setQuality: quality => set({ quality, isLowQuality: quality === 'Low' }),
        setAutoCycle: autoCycle => set({ autoCycle }),
        setIsRecording: isRecording => set({ isRecording }),
        setShowSettings: showSettings => set({ showSettings }),
        autoDowngrade: () => {
          const { quality } = get()
          if (quality === 'Epic') set({ quality: 'Medium' })
          else if (quality === 'Medium') set({ quality: 'Low', isLowQuality: true })
        },

        setLayerOpacity: (layer, opacity) => {
          const patch: Partial<Record<LayerOpacityField, number>> = {}
          patch[LAYER_OPACITY_FIELD[layer]] = opacity
          set(patch)
        },

        setAllLayerOpacities: opacities => {
          const patch: Partial<Record<LayerOpacityField, number>> = {}
          for (const key of Object.keys(opacities) as LayerKey[]) {
            const value = opacities[key]
            if (value !== undefined && key in LAYER_OPACITY_FIELD) {
              patch[LAYER_OPACITY_FIELD[key]] = value
            }
          }
          set(patch)
        },

        setFxEnabled: (fx, enabled) => {
          switch (fx) {
            case 'bloom':
              set({ bloomEnabled: enabled })
              break
            case 'godRays':
              set({ godRaysEnabled: enabled })
              break
            case 'chromaticAberration':
              set({ chromaticAberrationEnabled: enabled })
              break
            case 'vignette':
              set({ vignetteEnabled: enabled })
              break
            case 'filmGrain':
              set({ filmGrainEnabled: enabled })
              break
            case 'dof':
              set({ dofEnabled: enabled })
              break
            case 'trails':
              set({ trailsEnabled: enabled })
              break
            case 'beatCamera':
              set({ beatCameraEnabled: enabled })
              break
          }
        },

        setBloomIntensity: bloomIntensity => set({ bloomIntensity }),
        setMultisamplingEnabled: enabled => set({ multisamplingEnabled: enabled }),
      }),
      {
        name: 'visualiser-settings',
        storage: createJSONStorage(() => createDedupedLocalStorage()),
        partialize: state => ({
          quality: state.quality,
          visualLayer: state.visualLayer,
          bloomEnabled: state.bloomEnabled,
          bloomIntensity: state.bloomIntensity,
          godRaysEnabled: state.godRaysEnabled,
          chromaticAberrationEnabled: state.chromaticAberrationEnabled,
          vignetteEnabled: state.vignetteEnabled,
          filmGrainEnabled: state.filmGrainEnabled,
          dofEnabled: state.dofEnabled,
          multisamplingEnabled: state.multisamplingEnabled,
          trailsEnabled: state.trailsEnabled,
          beatCameraEnabled: state.beatCameraEnabled,
          autoCycle: state.autoCycle,
          presets: state.presets,
        }),
      }
    )
  )
)
