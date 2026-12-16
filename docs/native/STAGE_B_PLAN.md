# NEXUS DJ — Stage B plan (macOS + Windows desktop)

Owner: Desktop Integration. Status: **design only**. Do not start packaging,
install Electron, or add native build tooling before the HTML milestone
(ARCHITECTURE.md, AGENT_RULES.md). Facts below were checked on 2026‑12‑16 and
carry a source link. Lines marked **[verify]** were not confirmed from a
primary source and must be re-checked when Stage B starts.

Related files:
- `native/bridge/protocol.ts`: the typed IPC protocol (the contract the Stage A code is designed around).
- `native/bridge/telemetry-layout.ts`: the exact shared-memory layout for meters and positions (tested in `tests/unit/native/`).
- `native/engine/ARCHITECTURE.md`: the C++ engine design.
- `native/README.md`: the Stage B directory layout.

---

## 1. Goals and non-goals

Goals:
1. Reuse 100 % of the Stage A UI and TypeScript logic: library, mapping engine, analysis, and settings.
2. Swap only backends, behind the existing interfaces in `src/core/types.ts`:
   - `IAudioEngine` becomes `NativeAudioEngine`.
   - The `IControllerManager` transports become `native-midi` and `native-hid`.
   - `ILibrary` gets `TrackSource.kind = 'native'` file paths.
3. Get professional latency, routing and stability on macOS (CoreAudio) and Windows 10/11 (ASIO, WASAPI).
4. Ship signed, notarized, auto-updating installers.

Non-goals for B.0/B.1: Linux packaging, a plugin host (VST3/AU), DVS/timecode, or streaming-service integration.

## 2. Framework decision: **Electron** (with a C++ Node-API addon)

| Option | For | Against | Verdict |
|---|---|---|---|
| **Electron** | Same Chromium on macOS and Windows, so the Stage A UI, Canvas performance and Web APIs behave the same as the browser build we test. Main process plus `utilityProcess` give crash-isolated native hosting. Node-API addons are ABI-stable across Node releases ([nodejs.org](https://nodejs.org/learn/node-api)). Official signing, notarization and update tooling exists ([code signing](https://electronjs.org/docs/latest/tutorial/code-signing), [updates](https://www.electronjs.org/docs/latest/tutorial/updates)). | Bundle size and RAM. A Chromium security-update cadence to follow. Main-thread IPC must be designed carefully (handled in §4). | **Chosen** |
| Tauri 2 | Small binaries, Rust core | Uses WKWebView on macOS and WebView2 on Windows ([Tauri webview versions](https://v2.tauri.app/reference/webview-versions/)), so there are two browser engines to QA. The macOS WebKit build follows the OS release. Our C++ engine would need Rust FFI glue instead of Node-API. | Rejected: two engines, and it breaks the "same code as the browser build" premise |
| Qt WebEngine / CEF | Chromium plus a C++ host | Custom glue for everything Electron gives us (updates, signing helpers, IPC). Qt licensing adds a third licence regime. | Rejected |
| Native UI rewrite (e.g. JUCE GUI) | Lowest overhead | Discards the Stage A UI and logic. JUCE is AGPLv3 or commercial (§9). | Rejected |

Version facts:
- Latest stable is **Electron 45.7.0** (2026‑12‑09: Chromium 156.0.8078.129, Node 24.23.0). Supported majors are 45, 44 and 43 ([releases.electronjs.org](https://releases.electronjs.org/)).
- macOS floor: Electron ≥ 38 requires macOS 12+ ([Electron 38 blog](https://electronjs.org/blog/electron-38-0)). macOS 12 support was then dropped on `main`, and the change was backported to 44‑x‑y ([PR #52286](https://releases.electronjs.org/pr/52286)), so **macOS 13 is the floor for 44+** (inferred **[verify]**).
- Electron 43 is the last line with 32-bit Windows prebuilts ([v43.0.0](https://releases.electronjs.org/release/v43.0.0)). We ship **x64 and arm64** only.
- Policy: pin the newest stable major when B.1 starts, and follow minor releases monthly.

Web platform features in Electron:
- **AudioWorklet** is part of Chromium. It is kept only for the Stage A fallback engine, which stays shippable inside Electron as "Compatibility mode".
- **Web MIDI and sysex** are gated by session permission handlers using the `midi` and `midiSysex` permission strings. **WebHID** uses `hid` plus the `select-hid-device` event and `setDevicePermissionHandler`, and Chromium's HID blocklist applies unless overridden ([session API](https://electronjs.org/docs/latest/api/session), [device access](https://electronjs.org/docs/latest/tutorial/devices)).
- Stage B nevertheless moves MIDI and HID to native (§5), because native code gets better timestamps, exclusive access and vendor protocols. Electron's Web MIDI/HID remain a fallback transport.

## 3. Process model

```
┌──────────────────────── Renderer (sandboxed, contextIsolation) ────────────────────────┐
│ Stage A UI + app logic (unchanged)                                                     │
│ NativeAudioEngine implements IAudioEngine   ── mirrors DeckState/ChannelState/...      │
│ NativeControllerManager implements IControllerManager (TS mapping engine reused;       │
│   transports = native-midi / native-hid)                                               │
│ Library: TrackSource 'native' via window.nexusNative.fs (FS channel)                   │
└───────▲──────────────────────────────── MessagePort (ENGINE channel) ──────────────────┘
        │ ipcRenderer.invoke (FS)                       ▲  ToEngine / FromEngine (protocol.ts)
┌───────┴────────────── Main process ─────────────┐     │
│ windows, menus, dialogs, fs allow-list, updater │     │
│ Supervisor: spawns/restarts engine host,        │─────┤ MessageChannelMain: one port to each side
│ hands fresh MessagePort pairs (generation n)    │     │
│ powerSaveBlocker('prevent-app-suspension')      │     │
└─────────────────────────────────────────────────┘     │
┌──────────────── Engine host (Electron utilityProcess, "nexus-engine") ────────────────┐
│ JS glue (thin): decode protocol → addon calls; batches midi.in/hid.in; telemetry push │
│ ┌──────────────── nexus_native.node (C++ Node-API addon) ────────────────────────────┐│
│ │ RT audio thread (OS callback: CoreAudio IOProc / ASIO bufferSwitch / WASAPI event) ││
│ │   ◄─ SPSC command queue ─ control thread ◄─ N-API calls                            ││
│ │   ─► telemetry seqlock block (640 B) ─► host reads at 30–240 Hz                    ││
│ │   ─► recorder SPSC ring ─► writer thread ─► disk                                   ││
│ │ decoder pool threads · stretch prepare · RtMidi thread · hidapi read threads       ││
│ └────────────────────────────────────────────────────────────────────────────────────┘│
└───────────────────────────────────────────────────────────────────────────────────────┘
```

Why the engine runs in a **separate utility process** rather than in main:
- **Crash isolation.** A driver or addon crash (ASIO drivers are third-party code loaded into our process) kills only the host. Main restarts it and the renderer replays state (§6.3).
- **Main-thread freedom.** Electron's main thread handles window and IPC work; the audio control thread must never wait behind it.
- **Direct link.** `utilityProcess` gets MessagePorts from main ([utilityProcess](https://electronjs.org/docs/latest/api/utility-process)). Main creates a `MessageChannelMain` and transfers one port to the renderer and one to the host, as in the documented pattern ([MessagePorts](https://electronjs.org/docs/latest/tutorial/message-ports)). After that, renderer↔engine traffic never touches main.
- **Thread priorities stay native.** The RT callback thread is the OS's own: CoreAudio IOThread, ASIO driver thread, or our MMCSS "Pro Audio" thread for WASAPI. Node's event loop is never on the audio path.

## 4. The bridge

### 4.1 Commands (renderer → engine)
- **Path:** structured clone over the MessagePort → host JS → `addon.post(code, …)` → POD command → lock-free SPSC queue → applied at the start of the next audio callback.
- **Message kinds:**
  - Fire-and-forget `cmd` (transport, mixer, FX, jog).
  - `req`/`res` with an id and a timeout (`REQUEST_TIMEOUT_MS`).
- **Contract guards:** `protocol.ts` contains compile-time guards so that every member of `IDeck`, `IMixer`, `IEffects`, `ISampler`, `IRecorder`, `IAudioEngine` and `IControllerManager` is classified as a command, a request or renderer-local. If `src/core/types.ts` changes, `native/` stops compiling instead of silently losing a feature. This was verified by removing a method and observing TS2344.
- **Optimistic UI:** the renderer keeps optimistic mirrors (`getChannel`, `getState`) so the UI never awaits IPC. The engine echoes authoritative `state.*` events on discrete changes.

### 4.2 PCM
- **Native file paths.** Native tracks are decoded *in the host* (`pcm.decodeFile`), and the deck gets a `PcmHandle`. The renderer pulls samples only for analysis (`pcm.read`, 1 Mi-frame chunks).
- **Workaround inside the current contract.** `IDeck.load(info)` takes `PcmData`. `NativeAudioEngine.decode()` returns a `PcmData` and remembers `WeakMap<PcmData, PcmHandle>`, so `load()` with that same object sends only the handle.
- **Blob-sourced PCM** (renderer-decoded) is uploaded with `pcm.alloc`, then `pcm.write` (4 MiB chunks), then `pcm.commit`.
- **Cost.** A full PCM copy for analysis costs about 106 MB for 5 min of stereo float32 at 44.1 kHz. Native analysis is a later optimisation, see the interface request.

### 4.3 Telemetry and meters: why not a SharedArrayBuffer straight into native memory
- A `SharedArrayBuffer` cannot span OS processes.
- Wrapping native or shared memory as an external `ArrayBuffer` crashes in Electron 20+ because of the V8 memory cage. Native modules must copy into V8-allocated memory instead ([Electron blog: V8 memory cage](https://electronjs.org/blog/v8-memory-cage)).

Design:
1. The RT thread writes a **640-byte seqlock block** (`telemetry-layout.ts`, mirrored as a C struct in the engine doc) into an OS shared-memory segment owned by the host: `shm_open`/`mmap` on macOS, `CreateFileMapping` on Windows.
2. **Default (`push`):** the host copies the block under the seqlock at the rate set by `telemetry.configure` (default 120 Hz, 0 when the window is hidden) and posts an `ArrayBuffer`. That is 640 B × 120 Hz ≈ 77 kB/s, which is negligible.
3. **Optional (`shared`), only if measurements require it:** a renderer-preload helper maps the segment and memcpy's it into a renderer-allocated buffer on each `requestAnimationFrame`. This is memory-cage-safe because the destination is V8 memory. It needs a non-sandboxed preload, which is a security cost, so it is off by default.
4. **Reading** is `readTelemetry(buf, out)`. It allocates nothing per frame and retries torn reads. `applyDeckTelemetry` overlays continuous fields on the event-driven `DeckState` mirror, with a stale-load guard. `masterClockFromTelemetry` implements `getMasterClock()`.
5. **Smooth waveform scrolling.** The renderer extrapolates `position += rate × Δt` between frames, using the engine clock offset from `engine.clock`, an NTP-style exchange.

### 4.4 Controllers
- **Engine host:** RtMidi and hidapi run here. Input is timestamped on arrival in the host clock and converted to the renderer's `performance.now()` domain using the clock-sync offset. It is batched per wakeup as `midi.in`/`hid.in`.
- **Renderer:** the existing TS mapping engine maps the input and calls `ControlRegistry.dispatch` → `NativeDeck.jogTurn` → `cmd`.
- **Fast path (B.2, optional):** if renderer main-thread jank shows up in jog latency (§7 measurement), the TS mapping engine compiles a profile's continuous mappings into `FastpathRoute[]` data, evaluated in the host. Profiles remain data; nothing is hard-coded.
- **MIDI clock out** is generated natively from the engine's sample timeline (`midi.setClockOut`), instead of renderer timers.

### 4.5 Files (FS channel)
- **Interface:** `window.nexusNative.fs` (contextBridge) → `ipcRenderer.invoke` → main.
- **Allow-list in main:** reads only under user-granted roots (dialogs, library folders). Writes only under the recordings directory and app data.
- **Library:** keeps IndexedDB, which lives in the Electron profile and is not evicted like browser storage **[verify behaviour of `navigator.storage.persist()` in Electron]**. It stores `{kind:'native', path}` sources. `fs.watch` drives relink and missing-file detection. SQLite is optional later and not required.

## 5. Browser limitations → native solution

Other agents' `docs/<module>/LIMITATIONS.md` files did not exist yet when this was written; reconcile this table with them when they land.

| # | Browser limitation (Stage A) | Native solution (Stage B) |
|---|---|---|
| 1 | No buffer-size control: `latencyHint` only, and output latency is opaque | Explicit `bufferFrames`, ASIO / WASAPI exclusive / CoreAudio IOProc. The latency is known and reported in telemetry. |
| 2 | Multichannel output depends on `maxChannelCount`/`setSinkId`, and the channel order is unreliable | `NativeOutputMap` gives explicit device channel indices per bus, plus driver channel names in `NativeAudioDevice` |
| 3 | Phones on a second device need a second AudioContext, with an independent clock, drift and extra latency | **macOS:** an app-created private aggregate device with drift correction on the non-clock sub-device. **WASAPI:** a second stream plus engine-side adaptive resampling. **ASIO:** one driver only, so a multichannel interface is required, and the UI says so. |
| 4 | Device unplug means the context breaks and recovery is manual | Hot-plug listeners (CoreAudio property listeners, `IMMNotificationClient`, ASIO reset requests). The engine recovers automatically and falls back to the default device; see engine doc §8. |
| 5 | Background tab or timer throttling and App Nap | The audio thread is unaffected. `backgroundThrottling: false` on the main window, and `powerSaveBlocker('prevent-app-suspension')` while a deck plays or recording is on. |
| 6 | Storage quota or eviction for imported blobs | Tracks referenced by path, with no copies |
| 7 | File System Access permission re-prompts | Persistent path roots in main's allow-list |
| 8 | `decodeAudioData` is whole-file, resamples to the context rate and can't report progress | A native decoder pool with progressive decode (`pcm.progress`; a deck can start before the decode finishes) |
| 9 | Recording kept in memory or IndexedDB chunks, MP3 in JS | An RT→writer-thread ring that streams WAV/FLAC to disk with periodic header patch, crash-recoverable (engine doc §9) |
| 10 | Key lock quality and CPU limited in a worklet | Native time-stretch (signalsmith-stretch or Rubber Band; engine doc §5) |
| 11 | Web MIDI timestamps jitter with main-thread load, and sysex permission prompts | Host-side timestamps, no prompts, sample-accurate MIDI clock out |
| 12 | WebHID: chooser per device, blocklisted usages, no exclusive open, no vendor bulk USB | hidapi (exclusive open where the OS allows), and libusb for vendor bulk endpoints such as controller displays (Windows needs a WinUSB driver **[verify per device]**) |
| 13 | Control dispatch shares the UI main thread | Optional fast path (4.4) |
| 14 | Separate clocks (performance.now vs audio) | One engine clock, plus NTP-style sync to the renderer (`engine.clock`) |
| 15 | Microphone input via getUserMedia (processing, latency) | Native input channels on the same device and clock (`inputMap`). macOS needs `NSMicrophoneUsageDescription` and the TCC prompt. |

## 6. Robustness

1. **Device errors.** `device.lost` → `device.recovering` (backoff) → `device.recovered`, optionally with a fallback device. Decks keep their positions, and the playheads hold while there is no device.
2. **Error model.** `NativeError{code, recoverable}`, where `code` is a closed union in `protocol.ts`. The UI maps codes to toasts and help text.
3. **Engine-host crash.**
   - Main's supervisor restarts the host with backoff `[0, 250, 1000, 3000] ms`, up to 5 times per minute (`SUPERVISOR_POLICY`).
   - The renderer gets `engine.port` (a new generation) and replays its mirror through `engine.restore` (`EngineRestoreSnapshot`: settings, decks with source/position/playing, mixer, FX, sampler).
   - Target: audio is back in under 2 s.
   - The recorder's partial file is recovered with `recorder.listRecoverable`.
4. **Renderer crash or reload.** The engine keeps playing. A new renderer does `engine.hello` and adopts the engine's `state.*` snapshots, so the music never stops because of a UI bug.
5. **Settings fallback.** "Compatibility mode" switches to the Stage A WebAudio engine inside Electron when the native host gives up.

## 7. Latency targets (to be measured; nothing here is claimed yet)

| Path | Target | Measured how |
|---|---|---|
| Output buffer (CoreAudio, ASIO, WASAPI excl.) | 64–128 frames @ 48 kHz (1.3–2.7 ms) on capable hardware; 256 default | driver-reported + loopback |
| Round-trip audio (in → out) | ≤ 10 ms at 128 frames | loopback cable, impulse cross-correlation |
| WASAPI shared (IAudioClient3 small period) | ≤ 20 ms output; MS documents shared low-period streams can match exclusive latency ([MS Learn](https://learn.microsoft.com/en-us/windows/win32/CoreAudio/exclusive-mode-streams)) | same |
| MIDI note/jog → audible change | p95 ≤ 10 ms, p99 ≤ 15 ms at 128 frames | MIDI interface out → controller-in loop + audio capture |
| Renderer command → RT applied | p99 ≤ 3 ms (excluding buffer) | timestamps in command + RT ack counter in telemetry |
| Telemetry age at render | p99 ≤ 1 frame (8.3 ms @120 Hz) | engineTimeSec vs synced clock |
| Dropouts | 0 in a 4-hour soak, 4 decks + key lock + 2 FX units + recording, 128 frames, reference machines | telemetry `dropouts` |

## 8. Packaging, signing, notarization, installers, updates (after the HTML milestone only)

**Tooling**
- Electron Forge, which uses `@electron/packager`, `@electron/osx-sign` and `@electron/notarize` underneath. All Electron tools sign Windows builds via `@electron/windows-sign` ([code signing](https://electronjs.org/docs/latest/tutorial/code-signing)).
- The addon is built with node-addon-api plus CMake.js or node-gyp. Prebuilt per OS/arch with prebuildify, and loaded with `node-gyp-build` **[verify current maintenance status at B.0]**.
- Node-API is ABI-stable, so one binary per platform/arch serves all Electron versions ([nodejs.org](https://nodejs.org/learn/node-api)). CI still runs `@electron/rebuild` as a check ([native modules](https://electronjs.org/docs/latest/tutorial/using-native-node-modules)).
- Windows: `win_delay_load_hook: true` is required, because there is no `node.dll` (same source).
- `.node` files are asar-unpacked.

**macOS**
- Developer ID signing of every nested binary (the addon, helpers, any dylibs), hardened runtime, and entitlements:
  - `com.apple.security.device.audio-input` for microphone/inputs.
  - Electron's default JIT entitlements from osx-sign **[verify list at B.1]**.
- `NSMicrophoneUsageDescription` in Info.plist.
- Notarize with `notarytool`. altool uploads have been rejected since 2023‑11‑01 ([Apple](https://developer.apple.com/news/?id=y5mjxqmn)). Staple the ticket.
- Universal or separate arm64/x64 builds: separate builds, for smaller downloads.
- Do not use `allowLoadingUnsignedLibraries` for the utility process ([utilityProcess docs](https://electronjs.org/docs/latest/api/utility-process) advise against it).
- Deliverables: a DMG for manual install, plus a ZIP for Squirrel.Mac updates.

**Windows**
- Signing:
  - **Azure Artifact Signing** (formerly Trusted Signing, now GA): the cheapest option, and it removes SmartScreen warnings, but it is only available in some countries ([Electron docs](https://electronjs.org/docs/latest/tutorial/code-signing), [Microsoft](https://techcommunity.microsoft.com/blog/microsoft-security-blog/simplifying-code-signing-for-windows-apps-artifact-signing-ga/4482789)).
  - Fallback: an EV certificate in a cloud HSM (e.g. DigiCert KeyLocker), since OV certificates no longer help (same Electron page).
- Installers:
  - Squirrel.Windows: per-user, self-updating, and the default.
  - WiX MSI: for studios and offline/enterprise installs.
- ASIO: sign Steinberg's proprietary ASIO SDK licence agreement before **any** public distribution, including betas. Include the trademark attribution ([Steinberg FAQ](https://forums.steinberg.net/t/asio-sdk-proprietary-licensing-faq/1044024)).

**Auto-update**
- Electron `autoUpdater` (Squirrel) through `update-electron-app`. Two hosting options ([updates](https://www.electronjs.org/docs/latest/tutorial/updates)):
  - update.electronjs.org: free, but it requires a public GitHub repo and GitHub Releases, so it is unlikely to fit.
  - **Static storage (S3 or a CDN, `releases.json` / `RELEASES`)**: chosen.
- Channels: stable and beta.
- **Never update during a performance:**
  - Downloads happen only when no deck is playing and recording is off.
  - Install only on quit or explicit restart.
  - A "gig mode" flag disables update checks entirely.

**Crash reporting:** Electron `crashReporter` for the main, renderer and utility processes, plus addon minidumps, uploaded only with opt-in.

## 9. Library and licence choices (verified 2026‑12‑16)

| Component | Licence (source) | Use |
|---|---|---|
| ASIO SDK | Dual: **GPLv3** or Steinberg proprietary ([LibreArts](https://librearts.org/2025/11/steinberg-relicenses-vst3-and-asio/), [Steinberg FAQ](https://forums.steinberg.net/t/asio-sdk-proprietary-licensing-faq/1044024)). The proprietary licence is royalty-free and requires a signed agreement plus trademark attribution. | Proprietary licence (unless NEXUS DJ is released under GPLv3) |
| JUCE 8/9 | AGPLv3 or commercial. Starter (≤ $20k revenue): free. Indie (≤ $300k): $40/mo or $800. Pro: $175/mo or $3,500 ([JUCE forum EULA post](https://forum.juce.com/t/important-changes-to-the-juce-end-user-licence-agreement-for-juce-8/61265)). JUCE 9 has the same tiers and prices ([JUCE 9 post](https://forum.juce.com/t/juce-9-no-pricing-or-eula-changes/69000)). | Not used: we only need device I/O |
| PortAudio | MIT-style **[verify LICENSE.txt]**. Host APIs include ASIO, WASAPI, CoreAudio ([GitHub](https://github.com/PortAudio/portaudio)) | Alternative backend (B.0 spike) |
| RtAudio | "similar to MIT" ([GitHub](https://github.com/thestk/rtaudio)). CoreAudio, ASIO, WASAPI | B.0 spike to get sound fast |
| miniaudio | Public domain or MIT-0. **No ASIO** backend ([GitHub](https://github.com/mackron/miniaudio)) | Not sufficient on Windows; possibly used for decoders |
| RtMidi | "similar to MIT" plus a request to send modifications. CoreMIDI, WinMM/UWP ([GitHub](https://github.com/thestk/rtmidi)) | MIDI transport |
| hidapi | Choice of BSD-3, GPLv3, or the original HIDAPI licence ([GitHub](https://github.com/libusb/hidapi)) | HID transport (BSD-3) |
| libusb | LGPL-2.1+ ([GitHub](https://github.com/libusb/libusb)) | Vendor bulk USB only, dynamically linked |
| Rubber Band | GPLv2+ or commercial (no royalties) ([Breakfast Quay](https://breakfastquay.com/rubberband/license.html)) | Premium key lock if licensed |
| SoundTouch | LGPL-2.1 ([Arch package metadata](https://www.archlinux.org/packages/extra/x86_64/soundtouch), 2.4.1) | Fallback only (dynamic link) |
| signalsmith-stretch | MIT ([Qt attribution page](https://doc.qt.io/QT-6/qtmultimedia-attribution-signalsmith-stretch.html)) | **Default key lock** |
| Decoders (dr_libs, minimp3, FFmpeg) | **[verify]**. FFmpeg is LGPL or GPL depending on the build | B.1 decision |

Decision on the audio I/O layer:
- Own thin backend interface (`IAudioBackend`, engine doc §7).
- Direct CoreAudio HAL and WASAPI implementations. Aggregate creation, IAudioClient3 and exclusive event mode need direct API access anyway.
- Direct ASIO SDK under the proprietary licence.
- RtAudio is used only in the B.0 spike.

## 10. Testing plan (desktop acceptance)

1. **Protocol conformance (TS, CI on Linux).** Run the shared `IAudioEngine` and `IControllerManager` conformance suites against `NativeAudioEngine` connected to a **mock engine host**. The mock implements `protocol.ts` in TS and writes real telemetry frames with `TelemetryWriter`.
   - Already in place: layout, round-trip and seqlock tests (`tests/unit/native/telemetry.test.ts`, 7 tests passing).
2. **C++ unit tests (Catch2/GoogleTest):**
   - SPSC queue and seqlock under ThreadSanitizer.
   - Deck transport, loop and quantize logic.
   - Stretch accuracy: tempo error < 0.01 % over 10 min.
   - Recorder WAV header patching.
3. **RT safety.** Build with Clang RealtimeSanitizer (`-fsanitize=realtime`, `[[clang::nonblocking]]` on the callback) to catch malloc and locks on the RT path ([Clang RTSan](https://clang.llvm.org/docs/RealtimeSanitizer.html)). Windows platform support for RTSan is **[verify]**; there we use an allocation-hook counter in debug builds.
4. **Offline render.** A null backend renders deterministic output for scripted sessions. The output is compared with golden files at −90 dBFS tolerance.
5. **Latency rig.** Loopback cable plus a MIDI loop, measured against the table in §7. Results are recorded in `docs/native/MEASUREMENTS.md` with hardware, OS and buffer size. No number is published without a measurement.
6. **Hot-plug and sleep.** Unplug or replug the interface while playing, change its sample rate in Audio MIDI Setup or Windows Sound settings, sleep and resume, take an ASIO driver reset. The pass criterion is automatic recovery in under 3 s with no crash.
7. **Soak.** 4 hours, 4 decks, key lock, FX, recording, on a macOS arm64 machine and a Windows 11 x64 machine. Zero dropouts, flat RSS.
8. **Packaging checks:**
   - `codesign --verify --deep --strict`, `spctl -a -vv`, `stapler validate`.
   - `signtool verify /pa /v`.
   - Clean-VM install and uninstall on macOS 13+ (x64 and arm64) and Windows 10 22H2 / 11.
   - N-1 → N update test.
9. **Hardware matrix.** Each controller or interface is marked `tested-on-hardware` only with a logged test session (ControllerProfile.support semantics).

## 11. Phases

- **B.0 (after the HTML milestone):** spike. Electron shell, utility host, RtAudio sound, telemetry push, `NativeAudioEngine` deck play/seek. Go/no-go on the latency budget.
- **B.1:** direct backends, stretch, recorder, MIDI/HID transports, FS channel, crash recovery, signing and notarization pipeline.
- **B.2:** fast path, aggregate devices, WASAPI shared and second-device phones, auto-update channels, crash reporting.

## 12. Risks

| Risk | Mitigation |
|---|---|
| Renderer main-thread jank adds controller latency | Measure, then use the fast path (4.4) |
| ASIO driver quality varies, and drivers crash inside our process | Host-process isolation plus supervisor restart, and a driver blocklist |
| Electron's 8-week major cadence, Chromium security fixes | Node-API ABI stability, pin and monthly minor updates, CI with the latest major |
| Licence drift (ASIO, JUCE, Rubber Band terms change) | Re-verify the §9 links at B.0 and before each major release. Keep the licence register in `docs/native/`. |
| Large PCM copies for analysis (≈ 100 MB per track) | Chunked reads now. Native analysis behind `IAnalyzer` later (interface request). |
| Recorder `IRecorder.stop()` must return a `Blob` (multi-GB for long sets) | Interface request for an optional `path` in the result. Until then, `NativeRecorder.stop()` reads the finished file into a Blob only when it is ≤ 256 MB. Above that it returns an empty Blob with `fileName` set to the absolute path. This is a documented deviation, and the file is already safe on disk. |
| macOS privacy (TCC) prompts for microphone, and possibly Input Monitoring for some HID devices **[verify]** | Prompt only when the feature is enabled, and document it in setup |
| Security: a renderer with a powerful bridge | contextIsolation and sandbox on, a narrow typed API, an fs allow-list, no `nodeIntegration` |
