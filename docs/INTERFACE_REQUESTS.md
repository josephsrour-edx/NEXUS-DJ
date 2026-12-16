
## native (Desktop Integration), 2026-12-16
1. `DeckLoadInfo`: add optional `source?: TrackSource` (and allow `pcm` to be omitted when `source.kind === 'native'`), so the native engine can decode and load by path without copying about 100 MB of PCM across processes. Current workaround: `NativeAudioEngine.decode()` returns a `PcmData` tracked in a `WeakMap<PcmData, PcmHandle>`, so `load()` sends only the handle.
2. `IRecorder.stop()` / `recover()`: add an optional `path?: string` to the result (native recordings are already on disk and can be several GB). Workaround: return an empty Blob with `fileName` = absolute path when the file is over 256 MB.
3. `RecorderState.remainingSec` comment mentions `navigator.storage.estimate`. Native reports free disk space; please make the comment backend-neutral.
4. (Later) `IAnalyzer`: allow `analyze(trackId, source: TrackSource)` so Stage B can analyse natively without moving PCM to the renderer.

## library (Music Library Specialist)
- `ILibrary.on('changed')` has no `'settings'` kind. Workaround: `Library.onSetting(key | '*', cb)`. Request: add `'settings'` to the kind union (ids = keys).
- `ILibrary.createPlaylist` cannot express "allow duplicates". Workaround: optional `allowDuplicates` on `LibPlaylistNode` (default false).
- No `getBeatGrid(id)` on ILibrary: a grid saved before any analysis is unreachable via `getAnalysis`. Workaround: `Library.getBeatGrid(id)`.
- `getAudioBlob` permission failures: `FilePermissionError extends MissingFileError` (with `state`), so app/UI can show "re-grant access" instead of "missing". Consider exporting this from core.

## From controllers (MIDI/HID agent)
1. **Clock source for MIDI clock out:** `createControllerManager` accepts an optional `clock: () => {bpm, beatPhase} | null`, and the manager has `setClockSource()`. Please wire it to `engine.getMasterClock()` in `src/app` (otherwise `setClockOut` sends nothing). Optional: add `clockSource` to the contract's options.
2. **HID feedback / HID jog touch in `MappingEntry`:** the core `feedback` and `touch` fields are MIDI-only. The controllers module adds optional `hidFeedback: {field, kind, onValue?, offValue?}` and `hidTouch: {field}` (see `src/controllers/mapping/types.ts`). Consider adding them to core types.
3. **HID driver registration** is not in `IControllerManager`. Extras are exposed on the returned `ControllerManager` type: `registerHidDriver`, `registerHidLayout`, `createLearnSession`, `calibrateJog`, `getDeviceDetails`, `findConflictsDetailed`, `listBackups`/`restoreBackup`, `setClockSource`.
4. `ModifierDef.deckRemap` keys/values are interpreted as **1-based** deck numbers (matching control ids). Please document this in types.ts.

## From DSP (src/dsp)
1. **FX beat phase.** `FxInstance.setTiming(secondsPerBeat, beats)` has no phase reference. Beat-synced gates and rolls (`trans`, `roll`) therefore start their phase when activated, not on the beat grid. Request: an optional `setBeatPhase?(beatTimeAtCtxTime: { ctxTime: number; beat: number })` (or a phase argument to `setTiming`) so that `audio/effects` can align them to the master grid. Workaround: phase resets on `setActive(true)`; quantized activation by the FX unit gives the same result.
2. **Analyzer PCM ownership.** `IAnalyzer.analyze/waveform` cannot say whether the PCM may be transferred. The DSP module copies it by default (the deck still uses it), and `createAnalyzer({ transferPcm: true })` allows zero-copy. PCM backed by a SharedArrayBuffer is never copied, so the cheapest path is a deck that keeps PCM in SAB.
3. Optional fields that would be useful on `AnalysisResult`: `tuningCents`, `downbeatConfidence`. They are computed already and available from `analyzePcm(...).details`, but they are stripped from worker results to match the contract.

## From audio (Audio Engine agent), 2026-12-16
1. **`IDeck.spinback(sec)`**: the `deck.N.spinback` control has no contract method. The browser `Deck` exposes `spinback(sec)`, and the control falls back to `brake(0.3)` on other implementations. Please add `spinback?(sec: number): void` (and `setStopTime?(sec)` for the pause ramp) to `IDeck`.
2. **Settings store for FX presets:** `createAudioEngine` takes an optional `settings: { getSetting, setSetting }` (ILibrary fits). `IEffects` has no preset methods. Request: `listPresets/savePreset/applyPreset/deletePreset` on `IEffects`. They exist today on the concrete `Effects` class.
3. **PCM ownership on `IDeck.load`:** without cross-origin isolation the PCM is transferred, so the caller's arrays are detached. `engine.decode()` returns SharedArrayBuffer-backed PCM when isolated, so the deck and the analyzer can share it without copies. Please document in types.ts that `load()` may take ownership.
4. **`IRecorder.discard(id)`** is missing. `recover()` deletes the stored session after building the Blob. A discard would let the UI drop unwanted crash leftovers without building a Blob.
5. **Sampler cue:** the sampler bus has PFL (`mixer.setSamplerCue(on)` on the concrete Mixer), but `MasterState` has no `samplerCue` field.
6. **Engine error events** carry `{ kind, message, ... }`. The kinds are `init-failed`, `device-unavailable`, `device-removed`, `device-error`, `context-closed`, `interrupted`, `routing`, `input-unavailable`, `deck-reload-required` (`{deck, trackId}`). Consider typing this in core.
7. Re DSP request 1 (FX beat phase): agreed. Once `FxInstance.setBeatPhase?` exists, `audio/effects` will feed it from `getMasterClock()`.

## From UI (src/ui), 2026-12-16
1. **`IDeck.updateCue?(id, patch: Partial<CuePoint>)`.** The UI edits cue colour and label through it when the method exists. Otherwise it keeps a UI-side override and persists it via `library.saveCues`.
2. **`DeckState.beatJumpBeats?` / `loopSizeBeats?`** (optional). The beat-jump and auto-loop size readouts need them. Without them the UI shows the last size it dispatched.
3. **`AppContext.getPadInfo?(deck, pad) => {label, colour, active}`**. Without it, pad labels and sampler banking are computed by the UI (decks 1/3 → slots 1–8, decks 2/4 → 9–16) and may differ from the engine's mapping.
4. **Document trim normalisation.** The UI assumes `deck.N.trim` 0..1 maps to −24..+12 dB, so 0 dB is 2/3, and double-click resets to that value.
5. **Absolute seek control `deck.N.seek` (0..1).** The overview, scrub and grid editor call `deck.seek()` directly because no control id exists, so those actions cannot be MIDI-mapped.
6. **`IRecorder` "finished" event carrying `{blob, durationSec, format}`.** The download link only appears when recording is stopped from the UI button, because `app.record` / MIDI stops do not hand back the Blob.
7. **Control ids for sampler per-slot volume/pitch/mode and FX slot type-by-index.** The UI currently calls `ISampler.setSlot` and `IEffects.setSlot` directly for these.
8. **FX presets.** The UI stores presets in the `fxPresets` setting. It will switch to `IEffects.listPresets/savePreset/applyPreset` if audio request 2 is accepted.

## QA → Architect (2026-12-16)
1. **Test hook:** in dev/test builds (`import.meta.env.DEV` or `?test`), expose `window.__nexus = ctx` (the AppContext). Optionally also expose `window.__nexusReady: Promise<void>`, resolved after library/engine/controllers init. All e2e specs depend on this. Until it exists they report BLOCKED. The harness clicks `#nx-start button` like a user would.
2. **Meter tap point:** `MixerMeters.channels[i]` is pre-fader or post-fader? Please document it in types.ts. QA's spec "fader at 0 silences channel meter" assumes post-fader. The master-output check does not depend on this.
3. **Sample-accuracy expectation:** QA measures cue, hot-cue and loop-seam accuracy on the output audio with a tolerance of 1 render quantum (128 frames). Any de-click crossfade at loop seams should keep the seam centred on the loop point.
