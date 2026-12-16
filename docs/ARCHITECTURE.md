# NEXUS DJ — Architecture (single source of truth)

Owner: Principal Architect. Shared contracts live in `src/core/types.ts`,
`src/core/fx-contract.ts`, `src/app/context.ts`. **Do not change them without
the architect.** Add optional fields / new types in your own module instead and
note requests in `docs/INTERFACE_REQUESTS.md`.

## Technology
| Concern | Choice | Why |
|---|---|---|
| Language | TypeScript (strict) | shared types across UI, engine, workers; same code in Electron later |
| Build | Vite (dev server sets COOP/COEP → SharedArrayBuffer) | zero-config TS, workers, worklets |
| UI | Vanilla TS + DOM + Canvas 2D (OffscreenCanvas where available) | no framework overhead in a 60 fps, latency-sensitive app; no dependency risk |
| Audio | Web Audio API + AudioWorklet | only path to sample-accurate custom playback in browsers |
| Analysis | Web Workers (pure TS DSP) | never blocks UI or audio |
| Storage | IndexedDB (own thin wrapper) | local, offline, large blobs; File System Access handles stored for relinking |
| Controllers | Web MIDI (+sysex), WebHID | browser-native; Stage B swaps to native RtMidi/hidapi via same interfaces |
| Tests | Vitest (unit, node), Playwright-core driving system Chrome (e2e) | |
| Desktop (Stage B) | Electron + native N-API addon (C++: miniaudio/PortAudio-ASIO, RtMidi, hidapi) | keeps UI + logic; native addon replaces IAudioEngine/IControllerManager backends |

Runtime dependencies: **none** at Stage A, except an MP3 encoder if needed for
recording (must be justified in docs/DEPENDENCIES.md).

## Module map & ownership
```
src/core/          Architect — contracts, Emitter, ControlRegistry
src/app/           Architect — composition root, track loader, keyboard, pads logic, settings, crash recovery
src/audio/         Audio Engine agent — IAudioEngine, IDeck (AudioWorklet player, key lock), IMixer, IEffects (units/routing), ISampler, IRecorder, audio controls registration
src/dsp/           DSP agent — IAnalyzer (workers): BPM, grid, downbeat, key, loudness, silence, phrase, waveform; FxFactory effect algorithms
src/controllers/   MIDI/HID agent — IControllerManager, MIDI engine, HID layer + drivers, mapping engine, MIDI learn, profiles, diagnostics
src/library/       Library agent — ILibrary on IndexedDB, metadata parsers, import, playlists, smart lists, backups, integrity
src/stems/         Stems — htdemucs STFT/overlap-add (pure TS), resampler, ONNX worker, job queue, IndexedDB stem cache
src/ui/            UI agent — all DOM/Canvas views, waveform renderer, layouts, theme
native/            Desktop agent — Stage B design + bridge interfaces (no packaging before HTML milestone)
tests/unit         each owner adds tests for their module; QA owns cross-module tests
tests/e2e          QA — Playwright-core + system Chrome
docs/              everyone; COMPATIBILITY.md, LIMITATIONS.md, KNOWN_BUGS.md, CHECKLIST.md
```
Rule: a module imports only `src/core/*` and its own files. `src/app` and
`src/ui` may import any module's **public entry** (`src/<module>/index.ts`).

## Threading model
- **Audio thread** (AudioWorkletGlobalScope): deck players, meters, recorder tap. No allocation in `process()`, no locks, no postMessage per quantum (state is published at ≤ 60 Hz).
- **Main thread**: UI, control dispatch, mixer parameter automation (AudioParam.setTargetAtTime for de-zippering).
- **Workers**: analysis (pool of `min(2, cores-1)`), waveform, metadata hashing.
- **Stems worker** (one): ONNX Runtime Web (WebGPU or WASM threads = Settings → Stems) runs htdemucs per 7.8 s segment; one job at a time, deck jobs before library batches. Stems (vocals, drums, bass as int16, melody = residual) go to the deck worklet as SharedArrayBuffers and are re-mixed per source sample (`src/audio/dsp/stem-mix.ts`), so all stems at unity is bit-exact with the original and key lock / loops / scratch work unchanged.
- Decoding uses `AudioContext.decodeAudioData` (browser decodes off-thread). Decoded PCM is **transferred** (not copied) into the deck worklet.

## Audio graph (browser)
```
DeckWorklet[n] ─► ch.trim ─► EQ (3-band isolator: LR4 crossovers + kill) ─► colour filter ─┬─► pre-fader FX send
                                                                                           ├─► PFL tap ─► cue bus
                                                                                           └─► fader ─► xfader gain (A/B/THRU) ─► master sum
master sum ─► master FX ─► limiter ─► master vol ─► out pair M ; booth vol ─► out pair B
cue bus + master ─► phones mix ─► phones vol ─► out pair H (multichannel device) or second sink
```
Multi-output: destination.channelCount = maxChannelCount, ChannelMergerNode
places stereo pairs (discrete interpretation). When the device is stereo-only,
phones can go to a second device via a second AudioContext/MediaStream sink
(higher latency; documented).

## Control surface
All functions are `Control`s in the `ControlRegistry` (src/core/controls.ts).
MIDI, HID, keyboard and the on-screen UI dispatch through it. Ids are 1-based.

### Control id catalog (MUST be registered exactly as below)
Deck (N = 1..4) — registered by **audio**:
`deck.N.play` toggle · `deck.N.cue` momentary · `deck.N.cue_set` trigger · `deck.N.restart` trigger ·
`deck.N.reverse` toggle · `deck.N.brake` momentary · `deck.N.spinback` trigger ·
`deck.N.sync` toggle · `deck.N.master` trigger · `deck.N.quantize` toggle · `deck.N.keylock` toggle ·
`deck.N.slip` toggle · `deck.N.vinyl` toggle · `deck.N.censor` momentary ·
`deck.N.pitch` absolute bipolar · `deck.N.pitch_bend_up` / `pitch_bend_down` momentary · `deck.N.tempo_range` trigger (cycle) ·
`deck.N.jog` jog (value = revolutions, touch flag) · `deck.N.jog_touch` momentary · `deck.N.jog_search` jog ·
`deck.N.hotcue.K` momentary (K=1..8) · `deck.N.hotcue.K.delete` trigger ·
`deck.N.memory_cue` trigger · `deck.N.cue_prev` / `cue_next` trigger ·
`deck.N.loop_in` / `loop_out` / `reloop` / `loop_exit` / `loop_halve` / `loop_double` trigger ·
`deck.N.autoloop` trigger (current size) · `deck.N.loop_size` relative ·
`deck.N.autoloop.S` trigger, `deck.N.roll.S` momentary — S ∈ {1_32,1_16,1_8,1_4,1_2,1,2,4,8,16,32} ·
`deck.N.loop_move_fwd` / `loop_move_back` trigger · `deck.N.beatjump_fwd` / `beatjump_back` trigger · `deck.N.beatjump_size` relative ·
`deck.N.keyshift_up` / `keyshift_down` / `keyshift_reset` trigger · `deck.N.eject` trigger · `deck.N.save_loop` trigger
Mixer (C = 1..4) — **audio**:
`mixer.C.trim` abs · `mixer.C.eq.high|mid|low` abs bipolar · `mixer.C.kill.high|mid|low` toggle · `mixer.C.filter` abs bipolar ·
`mixer.C.fader` abs · `mixer.C.cue` toggle · `mixer.C.xf_assign` trigger (cycle A/THRU/B) ·
`mixer.xfader` abs bipolar · `mixer.master` · `mixer.booth` · `mixer.phones_vol` · `mixer.phones_mix` · `mixer.xf_curve` abs · `mixer.xf_reverse` toggle · `mixer.mic_vol` abs
FX (U = 1..2) — **audio**:
`fx.U.on` toggle · `fx.U.momentary` momentary · `fx.U.drywet` abs · `fx.U.beats_up` / `beats_down` trigger · `fx.U.beats` relative ·
`fx.U.type` relative (slot 1 type) · `fx.U.slot.K.on` toggle · `fx.U.slot.K.type` relative · `fx.U.slot.K.param.P` abs (K,P = 1..3) ·
`fx.U.assign.C` toggle · `fx.U.assign.master` toggle
Sampler (S = 1..16) — **audio**: `sampler.S.trigger` momentary · `sampler.S.stop` trigger · `sampler.volume` abs
Recorder — **audio**: `app.record` toggle
App / pads / browser — **architect (src/app)**:
`deck.N.load` trigger · `deck.N.pad.K` momentary (K=1..8, acts per pad mode) · `deck.N.pad_mode.<mode>` trigger ·
`deck.N.shift_pad.K` momentary ·
`deck.N.stem.<S>` toggle (on = audible) · `deck.N.stem.<S>.vol` abs — S ∈ {vocals, drums, bass, melody} ·
`deck.N.stem.acapella` / `stem.instrumental` / `stem.reset` trigger
UI — **ui**: `app.browser.scroll` relative · `app.browser.up` / `down` trigger · `app.browser.focus_next` trigger ·
`app.layout.next` trigger · `app.fullscreen` toggle · `app.view.library` toggle

## Persistence
IndexedDB database `nexus-dj` owned by library. Other modules persist via
`ILibrary.getSetting/setSetting` (keys: `ui`, `audio`, `keyboard`,
`fxPresets`, `recorder`, `controller.profiles` etc.). Controllers may keep
profiles in settings or their own object store via library settings.
Stems live in their own database `nexus-dj-stems` (StemCache, LRU, size limit in settings key `stems`)
so multi-hundred-MB audio never enters library backups.

## Native integration points (Stage B)
| Browser impl | Interface | Native replacement |
|---|---|---|
| WebAudio engine | IAudioEngine | C++ engine (CoreAudio / ASIO / WASAPI) via N-API, shared-memory meters |
| Web MIDI / WebHID | IControllerManager transports | RtMidi / hidapi / libusb in Electron main process |
| IndexedDB blobs + FS Access handles | ILibrary sources | real paths (`TrackSource.kind = 'native'`) + SQLite optional |
| decodeAudioData | IAudioEngine.decode | FFmpeg/libsndfile/dr_libs in native |
| Stems worker (ORT Web) | StemService worker protocol (`src/stems/protocol.ts`) | ONNX Runtime native (DirectML / CoreML / CUDA) in the engine process, same model + `pipeline.ts` maths |

## Analysis settings and sync notes

- Beat grids are **constant by default**: one tempo, one straight grid for the whole track (`AnalysisSettings.gridMode = 'constant'`). `'dynamic'` (Settings › Analysis) lets the grid add anchors where the music really drifts. Other options: BPM range preset, BPM rounding (auto / exact / whole), auto-analyse on import. Stored as library setting `analysis`; applied on the next analysis (`ANALYSIS_VERSION` 2 re-analyses older results on load).
- Sync latches the follower's tempo relation to the master (×0.5 / ×1 / ×2) when it locks on, so the relation and beat phase can't flip mid-mix. The phase-lock convergence time scales with the real control-tick interval (`phaseConvergeSec`) so a throttled timer can't make it overshoot and ring.
