# nexus-engine: C++ real-time audio engine (Stage B design)

Status: **design only**. No build system and no code until the HTML milestone.
The engine lives in the `nexus_native.node` Node-API addon, which is loaded by
the Electron `utilityProcess` "engine host". See `docs/native/STAGE_B_PLAN.md`
§3 for the process model and `native/bridge/protocol.ts` for the IPC
contract. The engine implements exactly the behaviour that `IAudioEngine` /
`IDeck` / `IMixer` / `IEffects` / `ISampler` / `IRecorder` in
`src/core/types.ts` specify. The Stage A WebAudio engine is the behavioural
reference, and shared conformance tests run against both.

Language and tooling: C++20. Builds with clang (macOS), MSVC or clang-cl
(Windows), and clang on Linux for CI and the null backend.

## 1. Threads

| Thread | Priority | May block/allocate? | Owns |
|---|---|---|---|
| **RT audio** (OS callback: CoreAudio IOProc thread / ASIO driver thread / our WASAPI thread registered with MMCSS "Pro Audio") | OS real-time | **Never** | DSP graph, deck players, mixer, FX, meters, telemetry write, recorder ring write |
| **Control** (N-API calls from host JS) | normal | yes | validates commands → SPSC queue; owns non-RT copies of state |
| **Garbage/reclaim** | low | yes | frees objects retired by RT (PCM buffers, stretchers, FX instances) |
| **Decoder pool** (N = min(2, cores-1)) | below normal | yes | file decode → PCM pages; progress events |
| **Recorder writer** | above normal (not RT) | yes (disk I/O) | drains recorder ring → encoder → file |
| **Device watcher** | normal | yes | hot-plug notifications, recovery state machine |
| **MIDI (RtMidi callback) / HID readers** | high (not RT) | may allocate in batching only | timestamps + forwards input; MIDI clock out scheduler |

## 2. Real-time callback rules (enforced, not aspirational)

1. **No allocation or free.** No `new`, `malloc`, `std::vector` growth, `std::string` or `std::function` captures that allocate. Every buffer is sized at `prepare(maxFrames, sampleRate)`.
2. **No locks.** No mutexes, condition variables or `std::atomic::wait`. Only lock-free atomics, `memory_order_acquire/release`.
3. **No system calls.** No file I/O, logging, `printf`, Objective-C messaging, COM calls (other than the backend's own buffer get/release), or thread creation.
4. **No exceptions.** The RT translation units are compiled with `-fno-exceptions` (or `noexcept` everywhere). No RTTI-dependent dispatch on the hot path.
5. **Bounded work.** Every loop is bounded by `frames × constant`. Command draining is capped at 256 commands per callback; the rest wait for the next callback.
6. **Denormals.** Set FTZ/DAZ on entry (`_mm_setcsr` / ARM FPCR.FZ).
7. **Mechanical enforcement.** `[[clang::nonblocking]]` on `Engine::process` and everything it calls. CI builds with `-fsanitize=realtime` (RealtimeSanitizer, https://clang.llvm.org/docs/RealtimeSanitizer.html). A debug-build allocation hook counts allocations on the RT thread id and asserts zero.
8. **Ownership transfer** (load a track, change the FX type) uses *pointer swap through the command queue*. The control thread builds the new object and sends a pointer. RT swaps it in and pushes the old pointer onto a **retire queue** (SPSC, RT→reclaim), so RT never frees.

## 3. Queues

- `SpscQueue<T, N>`: fixed-capacity ring with power-of-two `N`, trivially-copyable `T`, cache-line-padded head/tail, acquire/release. Used for:
  - `ControlToRt<Command, 4096>`: commands.
  - `RtToReclaim<void*, 1024>`: retired objects.
  - `RtToControl<RtEvent, 1024>`: track ended, loop wrapped, cue reached, overload.
  - The recorder ring (§9) is a byte-oriented SPSC of interleaved float32 frames.
- `Command` is a 64-byte POD: `{ u16 code; u8 deck; u8 flags; u32 serial; f64 a, b, c; i64 i; void* ptr; }`. The host JS glue maps `protocol.ts` messages to codes. Strings and cue arrays never cross into RT; cue sets are built on control as immutable arrays and swapped by pointer.
- **Overflow policy.**
  - Continuous controls (fader, jog) are coalesced on the control thread: the latest value wins per `(code, deck)` key per callback period.
  - Discrete commands are never dropped. If the queue is full, control retries on the next tick and reports `E_INTERNAL` after 100 ms.

## 4. Deck player

- **Source.** Immutable decoded PCM (`PcmBuffer`, float32 planar, the file's native rate) in 64 Ki-frame pages. The pages allow progressive decode: RT reads only below an atomic `validFrames` watermark, and plays silence past it while loading.
- **Transport.** The position is a 64-bit `double` in source frames. Per-callback rate = `pitchFader × range + bend + sync correction`, plus jog/scratch from the jog model (vinyl inertia model as in Stage A) and brake/start ramps.
- **Resampling.** When key lock is off: windowed-sinc polyphase (8–16 taps for scratch, 32+ when the rate is near 1). It also covers the file→device rate conversion.
- **Key lock.** When on, the time-stretcher (§5) is fed at the source rate and pulled at `rate`. Key shift is a pitch ratio on the same stretcher.
- **Quantize, sync and beat jump.** Grid math is shared with Stage A semantics: anchors → beat index → phase. Sync uses phase-locked rate correction (PI controller on beat phase error, clamped ±1 %).
- **Loops and rolls.**
  - Loop wrap is sample-accurate inside the block, by splitting the block at the boundary.
  - Rolls and slip keep a shadow "slip position" that advances at the normal rate.
  - Loop and hot-cue jumps get a 2 ms equal-power crossfade, to avoid clicks.
- **Reverse, censor, spinback and brake** are rate envelopes plus a direction flag.
- **Latency compensation.** The reported audible position is `renderPos − outputLatencyFrames × rate`, written to telemetry so UI playheads match what is heard.

## 5. Time-stretch / key lock options (licences verified 2026‑12‑16)

| Library | Licence | Notes | Plan |
|---|---|---|---|
| **signalsmith-stretch** | MIT (https://doc.qt.io/QT-6/qtmultimedia-attribution-signalsmith-stretch.html) | Header-only C++11. Good quality for polyphonic music; also used by Qt Multimedia | **Default**: no licence cost, closed-source OK |
| **Rubber Band** (R3 "finer" engine) | GPLv2+ or commercial, no royalties (https://breakfastquay.com/rubberband/license.html) | Highest quality; R2 "faster" engine for low CPU | Optional premium engine if a commercial licence is bought |
| **SoundTouch** | LGPL-2.1 (Arch package 2.4.1: https://www.archlinux.org/packages/extra/x86_64/soundtouch) | WSOLA. Cheap, but more artefacts at larger ratios. LGPL needs dynamic linking and relinkability | Fallback / low-CPU mode only |

Integration:
- The stretcher is behind `IStretcher { prepare(maxBlock, sr, ch); setRatio(time, pitch); process(in, inFrames, out, outFrames); latencyFrames(); reset(); }`.
- Every stretcher is **preallocated per deck at prepare()**. Engine switches build the new instance on control and swap it by pointer (§2.8).
- Stretcher latency is added to position compensation.
- **Selection criterion:** blind A/B at ±8 % and ±16 % plus CPU per deck at 128 frames, recorded in `docs/native/MEASUREMENTS.md`.

## 6. Mixer, FX and telemetry

**Mixer**
- The graph equals Stage A (ARCHITECTURE.md "Audio graph"):
  - Channel path: trim → 3-band isolator EQ (LR4) → colour filter → FX send → PFL tap → fader → crossfader → master.
  - Master path: FX → limiter → master/booth.
  - Phones: cue/master mix.
- Parameters are smoothed per sample (one-pole, 5 ms) on RT. Targets are written by commands.

**FX**
- FX algorithms are ported from `src/dsp` (same parameter ids and `FxDescriptor`s, returned in `engine.hello`).
- Each FX instance has `prepare/process/setParam/setTiming/setActive/tailSec` (mirrors `src/core/fx-contract.ts`).

**Meters**
- Peak: max |x| over the publication window, with release ballistics of 20 dB/s on the RT side.
- RMS: 300 ms exponential window.
- Clip latch: 1 s.

**Telemetry block**
- Exact layout = `native/bridge/telemetry-layout.ts`. The C++ mirror is below.
- Written once per callback at most, and rate-limited to ≥ 1 ms between publications.

```cpp
// Little-endian, natural alignment; NaN = null. Must match telemetry-layout.ts (layout v1).
struct NxDeckTelemetry {          // 64 bytes
  double   position, slipPosition, loopIn, loopOut;   // 0, 8, 16, 24
  float    rate, bpm, beatPhase, keyShift, pitchFader; // 32, 36, 40, 44, 48
  uint32_t loadSerial;                                 // 52
  uint8_t  playState, beatInBar;                       // 56, 57 (PLAY_STATES order)
  uint16_t flags;                                      // 58 (DECK_FLAG bits)
  float    loopBeats;                                  // 60
};
struct NxMeter { float peakL, peakR, rmsL, rmsR; uint32_t clip; uint32_t reserved; }; // 24 bytes
struct NxRecorderTelemetry { double elapsedSec, bytesWritten; float diskQueueFill; uint32_t droppedFrames;
                             float remainingSec; uint32_t reserved; };                  // 32 bytes
struct NxSamplerTelemetry { uint32_t playingMask; float progress[16]; uint32_t pad; };  // 72 bytes
struct NxTelemetry {
  uint32_t magic;            // 0  'NXDJ' = 0x4A44584E
  uint16_t layoutVersion;    // 4  = 1
  uint16_t headerSize;       // 6  = 64
  uint32_t totalSize;        // 8  = 640
  std::atomic<int32_t> seq;  // 12 seqlock (odd = writing)
  double   engineTimeSec;    // 16
  double   framesRendered;   // 24
  float    sampleRate, dspLoad;            // 32, 36
  uint32_t dropouts, bufferFrames;         // 40, 44
  float    outputLatencySec, inputLatencySec; // 48, 52
  uint32_t engineState, flags;             // 56, 60
  NxDeckTelemetry decks[4];  // 64
  NxMeter  meters[9];        // 320  (ch1..4, master, booth, phones, sampler, recorder)
  NxRecorderTelemetry recorder; // 536
  NxSamplerTelemetry  sampler;  // 568
};                            // 640
static_assert(sizeof(NxDeckTelemetry) == 64 && sizeof(NxMeter) == 24);
static_assert(offsetof(NxTelemetry, decks) == 64 && offsetof(NxTelemetry, meters) == 320);
static_assert(offsetof(NxTelemetry, recorder) == 536 && offsetof(NxTelemetry, sampler) == 568);
static_assert(sizeof(NxTelemetry) == 640 && std::atomic<int32_t>::is_always_lock_free);
```

Seqlock write sequence on RT:
1. `seq.fetch_add(1, relaxed)`
2. `atomic_thread_fence(release)`
3. Write the fields.
4. `seq.fetch_add(1, release)`.

Readers (host copier, or the optional preload helper) copy and retry if `seq` was odd or changed. That reader is `readTelemetry()` in TS, and an equivalent in C++ for the push copier.

## 7. Backends: `IAudioBackend`

```cpp
struct DeviceConfig { std::string uid; double sampleRate; uint32_t bufferFrames; bool exclusive;
                      std::vector<int> outChannels, inChannels; };          // explicit channel indices
class IAudioBackend {
 public:
  virtual std::vector<DeviceInfo> enumerate() = 0;                          // → NativeAudioDevice
  virtual Result open(const DeviceConfig&, IAudioCallback*) = 0;            // non-RT
  virtual Result start() = 0; virtual void stop() = 0; virtual void close() = 0;
  virtual LatencyInfo latency() const = 0;                                  // in/out incl. safety offset
  virtual void setListener(IDeviceListener*) = 0;                           // hot-plug / reset / format change
};
// IAudioCallback::process(const float* const* in, float* const* out, uint32_t frames, const TimeInfo&) [[clang::nonblocking]]
```

The engine always renders planar float32 at the device rate. The backend
converts formats where the driver needs it: int16/24/32 for ASIO and WASAPI
exclusive.

### 7.1 CoreAudio (macOS)
- **HAL IOProc** (`AudioDeviceCreateIOProcIDWithBlock`) directly on the device, not AUHAL:
  - It is the lowest-overhead path and gives full multichannel access.
  - Buffer size: `kAudioDevicePropertyBufferFrameSize`.
  - Latency = device latency + safety offset + buffer + stream latency (all queried properties).
  - AUHAL (`kAudioUnitSubType_HALOutput`) remains an alternative if we need its built-in format conversion or channel map (`kAudioOutputUnitProperty_ChannelMap`).
- **Channel maps.** Device channels are flattened across output streams. `NativeOutputMap` indices refer to this flattened list. Names come from `kAudioObjectPropertyElementName` per channel, where the driver provides them.
- **Aggregate devices.** For master and phones on two physical devices, create a **private** aggregate with `AudioHardwareCreateAggregateDevice` (macOS 10.9+; https://developer.apple.com/tutorials/data/documentation/coreaudio/audiohardwarecreateaggregatedevice(_:_:).md):
  - Sub-device list from the device UIDs.
  - Clock (main) device = the master-output device.
  - Drift compensation enabled on the other sub-devices **[verify exact dictionary keys at implementation]**.
  - The aggregate is destroyed on exit or when settings change.
  - User-created aggregates (Audio MIDI Setup, https://support.apple.com/102171) are listed with `isAggregate = true` and used as-is.
- **Hot-plug.** Property listeners on:
  - `kAudioHardwarePropertyDevices` (device list).
  - `kAudioDevicePropertyDeviceIsAlive` (our device died).
  - `kAudioDevicePropertyNominalSampleRate` (rate changed by another app).
  - `kAudioDevicePropertyBufferFrameSize`.
  - Listener callbacks only post to the device-watcher thread.

### 7.2 ASIO (Windows)
- Uses the Steinberg ASIO SDK under its proprietary licence (royalty-free, signed agreement, trademark attribution: https://forums.steinberg.net/t/asio-sdk-proprietary-licensing-faq/1044024). The SDK is dual-licensed GPLv3/proprietary since late 2025 (https://librearts.org/2025/11/steinberg-relicenses-vst3-and-asio/).
- **Driver loading.** Drivers are found through the registry (`HKLM\SOFTWARE\ASIO`) and loaded as COM objects **on the device-watcher thread, which is STA-initialised**. All non-callback ASIO calls happen on that thread.
- **Buffers.** `ASIOCreateBuffers` with the preferred or selected size. `bufferSwitchTimeInfo` is the RT callback, and it converts to and from the driver sample type (`ASIOSTInt32LSB`, `ASIOSTFloat32LSB`, `ASIOSTInt24LSB`, …). `ASIOOutputReady` is called when supported.
- **Driver messages.** On `kAsioResetRequest`, `kAsioBufferSizeChange` and `kAsioResyncRequest`, set a flag and let the watcher thread stop/dispose/re-init (§8). Never inside the callback.
- **Constraints.** One ASIO driver per process at a time, so phones on a different ASIO device is unsupported. The UI explains this and suggests WASAPI for the second output or a multichannel interface. Device and channel names come from `ASIOGetChannelInfo`.

### 7.3 WASAPI (Windows)
- **Exclusive mode** (`AUDCLNT_SHAREMODE_EXCLUSIVE` + `AUDCLNT_STREAMFLAGS_EVENTCALLBACK`): the app owns the endpoint and others are silenced (https://learn.microsoft.com/en-us/windows/win32/CoreAudio/exclusive-mode-streams).
  - The format must be device-supported (`IsFormatSupported`, preferring float32 or int24-in-32).
  - The period is negotiated: `GetDevicePeriod` minimum, with `AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED` → realign and retry.
  - The render thread waits on the event, is registered with MMCSS (`AvSetMmThreadCharacteristicsW(L"Pro Audio")`), and is the RT thread.
  - If another app holds the device, the error maps to `E_DEVICE_IN_USE`.
- **Shared mode:** `IAudioClient3::InitializeSharedAudioStream` with the minimum supported period when available (low-latency shared). Otherwise the default period. The engine format is float32 at the mix rate.
- **Second device** (phones on a different endpoint): a second event-driven stream on its own thread, fed from an SPSC ring of the phones bus. The RT thread of the primary device writes the ring. An adaptive resampler on the secondary thread keeps the ring fill at its target, which absorbs clock drift. That adds about 5–10 ms on phones only, and the UI shows the figure.
- **Hot-plug and defaults.** `IMMNotificationClient` (`OnDeviceStateChanged`, `OnDefaultDeviceChanged`, `OnDeviceRemoved`). On `AUDCLNT_E_DEVICE_INVALIDATED` from any call, enter recovery.

### 7.4 Null backend
Renders offline faster than real time. Used for CI tests, golden-file renders and the protocol mock.

## 8. Device recovery state machine (device-watcher thread)

```
RUNNING --(lost/reset/format change)--> LOST: RT outputs nothing (stream stopped); engine clock frozen;
   decks keep logical state; telemetry engineState=deviceLost; emit device.lost
LOST --> RECOVERING(attempt n): close; re-enumerate; reopen same uid (same config, else nearest rate/buffer);
   backoff 250 ms, 500 ms, 1 s, 2 s …; emit device.recovering
RECOVERING --(ok)--> RUNNING (emit device.recovered); decks resume if they were playing *only if* the user
   enabled "auto-resume after device recovery" (default OFF: silence is safer than surprise audio)
RECOVERING --(n ≥ 3 and fallback allowed)--> open system default output (stereo, master only); usedFallback=true
```

All of this runs off the RT thread. The RT callback only observes an atomic
`streamEpoch` and resets smoothing state when it changes.

## 9. Recording (non-RT writer)

- **RT side.** After the master or booth tap, RT copies interleaved float32 into a lock-free ring sized for **≥ 10 s** (e.g. 48 kHz × 2 ch × 4 B × 10 s ≈ 3.8 MB, preallocated at `recorder.start`). If the ring is full, RT drops frames and increments `droppedFrames` (telemetry), and the host emits `E_DISK_SLOW`. RT never waits.
- **Writer thread.** Wakes every 50 ms or at half ring fill. It converts to the chosen format, `wav16` / `wav24` / `wav32f` (and FLAC if added), with TPDF dither for 16-bit.
  - It writes large aligned chunks, and patches the RIFF/RF64 sizes every 5 s so a crash leaves a playable file. Above 4 GiB it uses RF64.
  - It also writes a sidecar journal (`.nxrec.json`: start time, format, last patched frame) that `recorder.listRecoverable` and `recorder.recover` use.
- **MP3.** Optional, via an encoder on the writer thread. Licence chosen at B.1 **[verify]**.
- **Disk space.** Free space is polled at 1 Hz on the writer thread (telemetry `remainingSec`). Below 2 minutes left it warns, and at 0 it stops cleanly with `E_DISK_FULL`.

## 10. Multi-output routing

Buses (master, booth, phones, sampler monitor, deck direct outs) render into
engine-internal stereo buffers. A routing matrix built from `NativeOutputMap`
copies bus pairs into device channels. Unmapped device channels are zeroed.
The matrix is rebuilt on control and swapped by pointer. "External mixer mode"
routes each deck pre-fader to its `deckDirect` pair, and the internal mixer
then only feeds phones/cue.

## 11. Node-API surface (host JS ↔ addon)

The addon is built with node-addon-api; Node-API is ABI-stable
(https://nodejs.org/learn/node-api). It is a thin, non-blocking API:
- `enumerate()`
- `open(config)` → Promise
- `post(code, deck, a, b, c, i)` → enqueue only
- `decode(path)` → Promise, runs on the pool
- `pcmRead(handle, ch, off, len, targetFloat32Array)` copies into a JS-allocated buffer. This is memory-cage safe; no external buffers (https://electronjs.org/blog/v8-memory-cage).
- `copyTelemetry(targetArrayBuffer)`
- `midi*`, `hid*`
- `onEvent(cb)` via a thread-safe function, batched.

No call blocks the host event loop longer than 1 ms. Anything slower returns
a Promise resolved from a worker.
