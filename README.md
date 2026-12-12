# Waveform

> Where the audio **is** the UI. A music discovery interface where every visual reacts to the signal in real time.

![Dashboard](src/assets/screenshots/dashboard.png)

**[Live Demo](https://wave-form-seven.vercel.app/)** · **[Technical Brief](#technical-achievements)**

---

## What it is
A browser-based music player and visualiser built on the Deezer public API. Search for any artist or track, play its 30-second preview, and watch 14 full-screen visual modes react to the music through beat detection, spectral analysis, WebGL shaders and GPU particles. The interface takes its colours from the current album art.

Want the whole song? Play it in another Chrome tab and press **Tab audio**: that tab's sound drives every mode. Local MP3 and WAV files can be dragged in too.

## Who it is for
Music fans who want a visual layer while they listen, and developers or recruiters looking at a frontend project that pushes the Web Audio API, Three.js and WebGL.

## 🖼️ Gallery

| Search & Discovery | Real-time Playback |
| --- | --- |
| ![Search](src/assets/screenshots/search_results.png) | ![Playing](src/assets/screenshots/playing.png) |

| Ambient Mode | Energy Mode (GPU Orb) |
| --- | --- |
| ![Ambient](src/assets/screenshots/fullscreen.png) | ![Energy](src/assets/screenshots/layer_energy.png) |

---

## ⚡ Features

### 🎨 Visual modes
Pick a mode from the **Mode** menu in the header, or press `V` to cycle. Switching modes plays a noise dissolve between scenes.

| Group | Mode | What you see |
| --- | --- | --- |
| Classic | **Ambient** | A reflective audio terrain with particles and the album gravity field |
| | **Energy** | A GLSL orb that cracks and throws light on bass peaks, with a GPU particle crown |
| | **Minimal** | A sparse particle field |
| | **Presets** | Butterchurn (MilkDrop) presets with blending and auto-cycling |
| Scenes | **Ember** | Flowing embers moved by layered noise |
| | **Ridgelines** | Stacked spectrum lines that scroll back in time |
| | **Flyover** | A canyon carved by the spectrum history that you fly through |
| | **Tunnel** | A shader tunnel whose walls are the last seconds of sound, with rings on the beat |
| | **Fluid** | A real-time fluid simulation with dye splats on each beat |
| | **Album** | The cover art breaks into particles and re-forms, so every track looks different |
| | **Attractor** | A strange attractor (Lorenz, Aizawa, Thomas or Halvorsen) traced by GPU particles, picked per track |
| Builds over the song | **Tree** | A tree that grows branch by branch as the song plays, with blossoms from the treble |
| | **Landscape** | A terrain drawn row by row from the spectrum, so the song leaves a map behind it |
| | **Skyline** | A city that adds buildings bar by bar, then flies you over it when the song ends |

### ✨ Look
- **Post-processing:** AgX tone mapping, selective bloom, SMAA, chromatic aberration that pulses on beats, film grain and vignette.
- **Feedback trails:** the previous frame is warped and fed back, so motion leaves light trails that zoom with the bass.
- **Beat camera:** spring-driven FOV kicks and drift on strong beats (toggle in visual settings).
- **Album palette:** OKLab k-means picks several swatches from the cover art, which colour both the UI and the shaders.
- **Reduced motion:** the system setting turns off camera kicks, trail zoom and flyovers.

### 🎧 Audio
- **Spectral analysis:** a 2048-point FFT in decibels feeds bass, mid and treble power, spectral flux and spectral centroid, on a log scale from 30 Hz to 16 kHz.
- **Beat detection:** combines bass energy variance with spectral flux to find onsets and estimate BPM, with a confidence value that scales visual reactions.
- **Tab audio:** shares another browser tab's sound via `getDisplayMedia` (desktop Chrome and Edge) and feeds it into the same analysers as the player.
- **Local files:** drag and drop MP3 or WAV files, with metadata read in the browser.
- **Waveform scrubber:** a mini oscilloscope progress bar you can seek with.
- **Recording:** press `R` in full screen to record the canvas to a video file.

---

## 🛠️ Technical Achievements

### 1. A render loop React never sees
Passing raw audio data through React state ruins frame rates. Waveform avoids it:
- A **single module-level rAF loop** reads the analysers and publishes features; visuals read them with `getState()` inside `useFrame`.
- Raw `Uint8Array` and `Float32Array` buffers are reused, never sliced or spread, so garbage collection stays quiet.
- Scene fades run on refs and uniforms, and layers only mount while visible, so hidden scenes cost nothing.

### 2. The GPU does the heavy work
- **GPGPU particles:** the Energy crown and the Attractor run their particle physics in ping-pong float textures (`GPUComputationRenderer`), up to about a million points on Epic quality.
- **Spectrum history texture:** a shared 128×128 ring texture holds the last few seconds of spectrum, which Ridgelines, Flyover and Tunnel sample directly in their shaders.
- **Instancing:** Skyline draws 240 buildings with one instanced mesh and procedural windows.
- **Shader warm-up:** shaders compile asynchronously before the first full-screen frame, so switching modes doesn't stutter.
- **Quality levels:** Low, Medium and Epic scale particle counts, simulation resolution and effects.

### 3. Building a picture from a whole song
Tree, Landscape and Skyline record the song into 240 time slots of audio features and spectrum bands as it plays. Each build's layout is seeded from the track, and recordings are cached, so switching back to a recent track picks up its build where it was. With tab audio, which has no track length, they build in 4-minute cycles.

### 4. Strict DOM/render boundary
- **D3** owns its simulation and DOM inside an SVG container.
- **Three.js** mutations happen inside `useFrame`, pulling state imperatively from Zustand to avoid re-renders.

---

## 🧠 Technical Challenges & Solutions

### Challenge: Spotify's development wall
Originally designed for Spotify, the project hit a dead end when Spotify restricted playback to Premium accounts in dev mode.
- **Solution:** pivoted to the **Deezer API**, whose public 30-second previews need no sign-in.

### Challenge: 30-second previews
Deezer only serves previews, and there's no free API for full-length tracks.
- **Solution:** **tab audio**. Play the full song in another tab and share it; the stream plugs into the same analysers, so every mode, Butterchurn included, follows it.

### Challenge: CORS
The Deezer API blocks direct browser requests.
- **Solution:** **Vercel rewrites** proxy `/deezer-api/*` at the edge, so there's no backend to run.

### Challenge: Beat detection accuracy
Volume thresholds miss beats in dense mixes.
- **Solution:** a **hybrid detector**. Energy variance catches the bass, spectral flux catches percussive hits, and together they give a confident beat signal.

---

## ⌨️ Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `Space` | Play / Pause |
| `←` / `→` | Previous / Next track |
| `F` | Toggle full screen |
| `V` | Cycle visual mode |
| `N` | Show or hide Now Playing (full screen) |
| `S` | Toggle visual settings (full screen) |
| `R` | Start / stop recording (full screen) |
| `P` | Blend to the next Butterchurn preset (Presets mode) |
| `/` | Focus search |
| `J` / `K` | Move through search results |
| `?` | Show all shortcuts |

---

## 🚀 Getting Started

### Prerequisites
- Node.js 18+
- **pnpm** (preferred)

### Installation
```bash
pnpm install
```

### Development
```bash
# Recommended (includes the Deezer API proxy)
vercel dev

# Plain Vite (no API proxy)
pnpm dev
```

### Checks
```bash
pnpm test:run   # Vitest unit tests
pnpm lint       # ESLint
pnpm build      # Type check and production build
```

---

## 📦 Stack
- **Framework:** React 18, TypeScript, Vite
- **3D and visuals:** Three.js, React Three Fiber, postprocessing, D3.js, Butterchurn
- **State and animation:** Zustand, Framer Motion
- **Audio and metadata:** Web Audio API, Screen Capture API, music-metadata-browser
- **API:** Deezer (via Vercel rewrites)
- **Hosting:** Vercel

---

Developed by [Keagan Herman](https://github.com/Keagan-Herman)
