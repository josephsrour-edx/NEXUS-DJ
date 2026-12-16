# Audio engine: browser limitations and native plan

Stage A is the Web Audio API with AudioWorklet (Chrome or Edge recommended). Each item below says what we do in the browser and what the Stage B native engine (`IAudioEngine` behind the N-API bridge) does instead.

## 1. Output latency
- **Browser:** `AudioContext({ latencyHint })`. `'interactive'` asks for the smallest buffer the OS mixer allows. `EngineStats.baseLatency` (`ctx.baseLatency`, the processing buffer) and `outputLatency` (`ctx.outputLatency`, the OS mixer and device) show what we actually got. Typical values: Chrome on macOS is about 10 ms + 10–20 ms. Chrome on Windows (shared-mode WASAPI) is about 10 ms + 20–40 ms. Linux (PulseAudio/PipeWire) is 20–60 ms in total. In headless Chrome on our CI container we measured baseLatency 0.010 s and outputLatency 0.030 s with `interactive`, and 0.023 s / 0.07 s with `playback`. A numeric `latencyHint` is only a request.
- Changing `sampleRate` or `latencyHint` rebuilds the AudioContext. Decks keep their track, position, play state, loop and settings. Mixer, FX and sampler state are kept too. This was verified in headless Chrome: playback continues after `applySettings({ latencyHint: 'playback' })`.
- **Native:** CoreAudio with a HAL buffer of 32–128 frames, ASIO with the driver buffer size, WASAPI exclusive/event mode. Expect 3–10 ms round trip.

## 2. No ASIO or exclusive mode
- Browsers always go through the OS shared mixer (WASAPI shared, CoreAudio default mixing, PulseAudio/PipeWire). There is no ASIO, no exclusive mode, and no control over the device buffer size or bit depth.
- **Native:** ASIO SDK (Windows, via PortAudio or a dedicated host), WASAPI exclusive as the fallback, CoreAudio AUHAL on macOS (aggregate devices are supported), ALSA/JACK/PipeWire on Linux.

## 3. Device selection (`setSinkId`)
- `AudioContext.setSinkId()` exists in Chrome/Edge 110 and later. Firefox and Safari do not have it. There we keep the system default output and emit a `routing` error with an explanation. `supportsSetSinkId()` is exported so the UI can grey out the selector.
- Device labels from `enumerateDevices()` are empty until the page has had a media permission (a mic `getUserMedia` grant). Then `listDevices()` returns ids with generic labels.
- **Device changes:** on `devicechange` we emit `device-change` with the new list. If the selected output (or the headphones device) disappeared, we fall back to the default device and emit `error {kind:'device-removed'}`. If the context fails (Chrome `error` event) or closes unexpectedly, the engine rebuilds the context on the default device (`kind:'device-error'` / `'context-closed'`). Safari's `interrupted` state is reported and we try to resume.
- **Native:** the device list and hot-plug come from the OS (CoreAudio property listeners, `IMMNotificationClient`), with stable device UIDs.

## 4. Multichannel output
- `destination.channelCount` is set to `maxChannelCount` with `'discrete'` interpretation. A `ChannelMergerNode` places master, booth, headphones and the per-deck direct outs on stereo pairs (`AudioOutputRouting.*Pair`).
- **Caveats:** Chrome reports more than 2 channels only for devices that the OS exposes as multichannel. Many class-compliant DJ interfaces show up as several stereo devices instead, so only pair 0 is reachable. macOS: use an Aggregate Device or select the interface as a 4-channel device. Windows shared mode often reports only the configured speaker layout (for example "Stereo"); set the device to 4.0 or 5.1 in Sound settings to expose more channels. A pair beyond the device's channels is skipped and reported as a warning. **Not verified on real hardware**: our CI device is a 2-channel fake sink.
- **Headphones on a second device (fallback):** `phonesDeviceId` sends the phones bus into a `MediaStreamAudioDestinationNode` and plays it through an `<audio>` element with `setSinkId`. This adds a further 20–100 ms of latency and drifts slowly against the main device clock (there is no shared clock or resampling). It is fine for previewing, not for beat matching by ear.
- **Native:** one full-duplex device with N channels, or several devices with drift compensation (adaptive resampling).

## 5. Autoplay and user gesture
- Browsers start an AudioContext as `suspended` until a user gesture. `engine.init()` may run at startup. `engine.resume()` must be called from a click or key handler (the UI's "start audio" overlay). MIDI input does **not** count as a gesture.
- Microphone and external input need a `getUserMedia` permission prompt. We disable echo cancellation, noise suppression and AGC. The browser may still resample the input.

## 6. Background tabs
- Audio rendering continues in background tabs, and audible tabs are exempt from intensive timer throttling. Main-thread timers, however (the 16 ms engine tick that drives sync phase correction, master handover, FX tempo following, ring-buffer polling and state events), can be throttled to about 1 Hz when the tab is hidden and silent. Playback itself is unaffected because it is sample-accurate in the worklet. Beat-sync phase correction gets coarser, and the dropout watchdog is paused while the page is hidden.
- **Native:** the engine thread runs independently of the UI.

## 7. Audio thread and DSP notes
- `process()` in the deck, meter and capture worklets does not allocate. Exception: when the page is **not** cross-origin isolated (no SharedArrayBuffer), state, meters and capture blocks are posted with `postMessage`. That is at most 60 Hz for decks, 30 Hz for meters and about 6 Hz for capture, and the message envelope is unavoidable there. The dev and preview servers send COOP/COEP, so SAB mode is the normal case. Both modes are tested.
- Without SAB, PCM is **transferred** into the deck worklet: the caller's `PcmData` arrays are detached after `deck.load()`. With SAB, the PCM is copied once into shared memory, and `engine.decode()` already returns SAB-backed PCM, so there is no extra copy. If the audio device is lost while not isolated and the worklet cannot hand the PCM back, the deck emits `error {kind:'deck-reload-required'}`.
- Key lock and key shift use WSOLA (about 46 ms grains, ±12 ms search) with random access to the whole track. It is clean on tonal material (unit-tested: 440 Hz at rate 1.25 stays 440 Hz, and output on sines is click-free). Transients smear slightly at large stretch factors (beyond ±25 %), which is typical for WSOLA. Key lock switches off automatically while scratching, braking or spinning back, and at rates outside 0.25–4×. The switch uses a 6 ms crossfade. There is no anti-alias filter when resampling at rates above 1 without key lock (fine for ±16 %; audible aliasing only at extreme rates).
- The limiter is a `DynamicsCompressorNode` (threshold −1 dB, ratio 20, attack 1 ms, its makeup gain removed). It is not a true-peak brickwall: we measured a peak overshoot of about 1 % (+0.1 dB) with +12 dB of trim into it. **Native:** a look-ahead true-peak limiter.
- `dspLoad` uses `AudioContext.renderCapacity` when the browser has it. Otherwise it is the time our worklets spend in `process()` (measured with `performance.now()`/`Date.now()`, 1 ms resolution averaged over 1 s), divided by audio time. Native Web Audio nodes (EQ biquads and others) are not included. The dropout counter compares rendered frames (from the meter worklet's frame counter) with wall-clock time, so it catches render stalls. It cannot see an OS-level underrun that does not delay rendering.
- Sampler BPM sync changes the playback rate (pitch follows tempo, like a turntable).
- MP3 recording supports only sample rates of 48 kHz and below (LAME limit). Recording at 88.2/96 kHz gives a clear error, and WAV must be used instead.

## 8. Recording storage
- Chunks of about 1 MB or 0.5 s go to the IndexedDB database `nexus-dj-recorder` (from the main thread; the capture worklet only writes a pre-allocated ring). A `pagehide` handler also flushes pending audio on reload/close. At most about 0.5–1 s of audio is lost in a crash (the last write may still be in flight when the page dies). `listRecoverable()`/`recover()` rebuild a valid WAV header (a torn trailing frame is dropped). `recover()` deletes the stored chunks after building the Blob, so the app should save the Blob right away.
- WAV is limited to 4 GB (RIFF). That is about 3.4 h at 24-bit/44.1 kHz and 2.6 h at 32f/48 kHz. RF64 is not implemented yet.
- `remainingSec` comes from `navigator.storage.estimate()`. That estimate is a quota (often a share of the free disk space), not the actual free space. Ask for `navigator.storage.persist()` (app) to avoid eviction.

## 9. Integration notes (for app and UI)
- `createAudioEngine({ fxFactory, settings? })`: `settings` (for example the ILibrary) stores FX presets under `fxPresets`. The returned object also has these extras: `deck.spinback(sec)`, `deck.setStopTime(sec)`, `mixer.setSamplerCue(on)`, `effects.listPresets/savePreset/applyPreset/deletePreset`.
- `registerAudioControls(registry, engine, { onRecordingFinished })`: `app.record` downloads the file by default.
- `engine.getMasterClock()` gives `{ bpm, deck, beatPhase }` for MIDI clock out.
- Not verified on hardware: multichannel interfaces, `setSinkId` switching between real devices, hot-unplug recovery. These paths are implemented but have only been exercised in headless Chrome with a fake output device.
