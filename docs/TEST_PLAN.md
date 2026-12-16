# NEXUS DJ — Test Plan

Owner: QA. How to run everything: [`tests/README.md`](../tests/README.md). Feature/controller status: [`COMPATIBILITY.md`](COMPATIBILITY.md).

## 1. Principles

- **Measure the output, not just the state.** Where it matters (pitch, key lock, cue/loop accuracy, EQ, crossfader, FX, recorder) e2e tests record the real Web Audio output through a test-only tap and analyse it. `DeckState` alone can lie.
- **Ground truth is generated, not guessed.** `tests/fixtures/generate.mjs` synthesises every fixture deterministically and writes `truth.json`. The truth is then checked by *independent* reference DSP (`tests/unit/qa/lib/reference-dsp.ts`: BS.1770 loudness, Krumhansl key, autocorrelation tempo) and decoded by ffmpeg, so a wrong fixture cannot make a broken analyser look correct.
- **Four result states:** pass · fail · **blocked** (precondition missing, e.g. the app is not integrated or an API is absent; never counted as a pass) · skip.
- **Simulation is labelled.** Anything driven by the fake Web MIDI device is reported as `[SIM]` / "tested in simulation". It proves the app's MIDI pipeline. It is **not** evidence that any real controller works. No test in this repo touches real hardware, and nothing may be marked "tested on real hardware" without a signed-off manual run (§6).
- **Measurement tools are self-tested.** `00-harness-selftest` checks the tap, phase decoder, loop-seam detector, spectral helpers, WAV inspector and fake MIDI against native Web Audio (no app). If it fails, no other e2e result counts.

## 2. Test levels

| Level | Where | Runs on | What |
|---|---|---|---|
| Module unit | `tests/unit/<module>/` (module owners) | Node / Vitest | algorithms, parsers, mapping engine, DB |
| QA cross-module unit | `tests/unit/qa/` | Node / Vitest (+ fake-indexeddb, ffmpeg if present) | fixtures vs truth; dsp vs truth + reference; library × real fixture files; control catalog vs audio registration; profiles vs catalog; key notation dsp ↔ library |
| E2E | `tests/e2e/specs/*.spec.mjs` | system Chrome (playwright-core), vite dev or preview | the integrated app through `window.__nexus` + real DOM keyboard + fake MIDI + output tap |
| Soak | `tests/e2e/soak.mjs` (opt-in `NEXUS_SOAK=1`) | Chrome, 30 min | dropouts, DSP load, heap, CPU per minute |
| Manual / hardware | §6 checklists | real devices | latency, controllers, multi-output, desktop |

## 3. Test hooks required from the app (requested in `docs/INTERFACE_REQUESTS.md`)

1. Dev/test builds expose `window.__nexus` = the `AppContext` (all specs depend on it).
2. Optional `window.__nexusReady: Promise<void>` resolved once library/engine/controllers are initialised.
3. The start overlay (`#nx-start button`) is clicked by the harness like a user would; selector overridable via `options.startSelector`.
4. Ambiguity to resolve: are `MixerMeters.channels` pre- or post-fader? The spec "fader at 0 silences channel meter" assumes post-fader; the master-output check is independent of that choice.

## 4. Tolerances (single source: `tests/e2e/lib/spec-utils.mjs` → `TOL`)

| Quantity | Tolerance | Rationale |
|---|---|---|
| BPM (constant-tempo synthetic) | ±0.1 BPM | fixtures are exact; pro analysers report 2 decimals |
| Beat-grid phase | ±10 ms (mod beat) | audible flam threshold ≈ 10–20 ms |
| Downbeat | exact bar position | |
| Key | exact tonic + mode (relative-key confusion is reported as a note but still a failure) | |
| Integrated loudness | ±0.5 LU | EBU Tech 3341 allows ±0.1 for meters; we allow approx. R128 |
| Silence start/end | ±0.25 s | threshold-dependent |
| Duration | ±0.06 s (lossy codecs: encoder delay/padding) | |
| Deck position advance vs `rate` | ±1 % over 10 s | |
| Output frequency (pitch / key lock / key shift) | ±0.5 % | |
| Sync | BPM ±0.01; median beat-phase ±0.02 beat; worst sample ±0.06 beat | |
| Cue / hot cue / loop seam / loop period | ≤ 128 samples (1 render quantum), measured on output audio | brief requirement |
| Fader 0 / master 0 | output peak < −80 dBFS | |
| EQ kill | ≥ 20 dB on the killed band, others within 4 dB | isolator behaviour |
| Crossfader | ≥ 40 dB attenuation of the off side at the end stops | |
| FX audibility | feature distance > max(1.5 dB, 3 × dry-vs-dry noise) on, < threshold after off + 4 s tail | catches placeholder/no-op FX |
| Recorder | duration within 0.25 s of wall clock and of `elapsedSec`; content 440 ± 2 Hz | |

## 5. Acceptance criteria → tests

Status key: **R** = automated, ready (runs now) · **W** = automated, written against the contracts, waits for integration (BLOCKED today) · **M** = manual/hardware procedure (§6) · **G** = gap (not covered yet).

### 5.1 Audio

| # | Criterion | Test | Method | Status |
|---|---|---|---|---|
| A1 | App boots with no console errors / uncaught exceptions, cross-origin isolated | e2e `01-boot` | console + pageerror listeners fail any test | W |
| A2 | All control ids in ARCHITECTURE are registered with the right kind | e2e `01-boot`; unit `qa/contracts` (audio part, stub engine) | catalog diff | audio part **R**, full W |
| A3 | Every control dispatches on empty decks without errors | e2e `01-boot` | | W |
| A4 | 4 decks play simultaneously; positions advance at `rate` for 10 s; meters non-zero; 0 dropouts | e2e `03-playback` | state sampling + meters + tap + `getStats().dropouts` | W |
| A5 | Pitch fader sets rate = 1 + fader × range; audio follows | e2e `03-playback` | 20.5 Hz timecode frequency on output | W |
| A6 | Key lock keeps pitch at +8 % tempo; key shift ±n semitones | e2e `03-playback` | 440 Hz sine, output FFT | W |
| A7 | Sync: BPM match and beat-phase alignment; holds 20 s; follows master; off keeps tempo | e2e `04-sync` | positions vs truth grids + `beatPhase` | W |
| A8 | Cue / CUE preview / hot cue start at the stored point (≤ 1 quantum) | e2e `05-cues-loops` | onset phase of timecode vs calibration | W |
| A9 | Loops wrap within 1 render quantum (auto, 1/4, manual, at +6 % tempo); quantized loop in/out; halve/double/reloop; roll returns to slip position; beat jump; reverse; brake | e2e `05-cues-loops` | phase-jump detection on output; period in samples | W |
| A10 | Fader 0 silences channel; trim; master 0 | e2e `06-mixer` | tap + meters | W |
| A11 | EQ kills/isolator, EQ boost, colour filter | e2e `06-mixer` | band energy on output | W |
| A12 | Crossfader A/B/THRU, reverse, cut curve, assign cycle | e2e `06-mixer` | 440 Hz vs 1 kHz on decks 1/2 | W |
| A13 | Headphone PFL independent of fader; phones mix | e2e `06-mixer` (bus level via meters) | multichannel / second-sink routing only manual | W + M |
| A14 | Every FX type audibly changes output; off returns to dry; dry/wet 0 transparent; beats ×2; channel assignment isolation | e2e `07-effects`; unit `qa/dsp-vs-truth` (descriptor contract) | spectral + envelope + stereo feature distance | descriptors **R**, rest W |
| A15 | Recorder WAV 16/24/32f valid, right duration and content; MP3 if offered; pause excludes time; crash recovery after reload | e2e `08-recorder` | in-page RIFF parse + decodeAudioData | W |
| A16 | No dropouts / no leaks over 30 min of 4-deck use | `soak.mjs` | per-minute log; fail on dropouts, errors, heap +50 MB | W (opt-in) |
| A17 | Output latency / audio-to-controller latency | — | loopback with `click_120.wav` (§6) | M |
| A18 | Multi-output (master/booth/phones pairs), device switching, device loss | — | headless Chrome has a 2-ch fake sink only | M |

### 5.2 Analysis (DSP)

| # | Criterion | Test | Status |
|---|---|---|---|
| D1 | BPM ±0.1 on 90/120/124/128/140/174 + click + silence-padded | unit `qa/dsp-vs-truth` (Node, `analyzePcm`); e2e `02-import-analysis` (workers in app) | unit **R (passing)**, e2e W |
| D2 | Grid phase ±10 ms + downbeat | same | unit **R (passing)**, e2e W |
| D3 | Variable-tempo grid 120→126 | same | unit **R (passing)**, e2e W |
| D4 | Key (8 keys incl. 4 relative pairs) | same | unit **R (passing)**, e2e W |
| D5 | LUFS ±0.5 on −20 dBFS sine; agrees with BS.1770 reference on drum loops; auto-gain = −14 − LUFS | same | unit **R (passing)**, e2e W |
| D6 | Silence detection | same | unit **R (passing)**, e2e W |
| D7 | Waveform length & band content; mono input | unit `qa/dsp-vs-truth` | **R (passing)** |
| D8 | MP3-decoded analysis (encoder delay) | e2e `02` (`drums_128.mp3`, `key_Am.mp3`) | W |

### 5.3 Library

| # | Criterion | Test | Status |
|---|---|---|---|
| L1 | Import WAV (PCM16/24/float, mono, 48 k), AIFF (16/24), FLAC, MP3 (CBR/VBR, ID3v2.3/2.4), M4A, OGG, Opus | unit `qa/library-vs-fixtures` (fake-indexeddb); e2e `02` | unit **R (passing)**, e2e W |
| L2 | Tags: RIFF INFO, RIFF `id3 `, AIFF NAME/AUTH + `ID3 `, Vorbis comments, ID3 UTF-16, MP4 atoms; BPM/key tags; artwork | same | unit **R (passing)**, e2e W |
| L3 | Broken / empty / truncated files don't break a batch or the app | same | unit **R (passing)**, e2e W |
| L4 | Duplicate import detected | e2e `02` | W |
| L5 | Tracks, edits, cues, playlists (folders, order, smart), history, settings, UI settings persist across reload | unit (new Library instance on same DB) ; e2e `11` (real page reload) | unit **R (passing)**, e2e W |
| L6 | Backup → restore; export → import into a fresh profile; integrity check | unit + e2e `11` | unit **R (passing)**, e2e W |
| L7 | Missing files / relink (FS Access handles) | — | G (needs a real directory handle; manual in Chrome) |

### 5.4 Controllers

| # | Criterion | Test | Status |
|---|---|---|---|
| C1 | Web MIDI init, device listing (in/out) | e2e `09-midi` | W [SIM] |
| C2 | MIDI learn (Note and CC) → mapping → control fires; LED feedback sent | e2e `09-midi` | W [SIM] |
| C3 | Absolute CC, 14-bit pitch bend | e2e `09-midi` | W [SIM] |
| C4 | Hot-unplug reported, no errors, unplugged input ignored; replug re-binds profile; LED state resynced | e2e `09-midi` | W [SIM] |
| C5 | Profile export/import round-trip; conflict detection; diagnostics stream | e2e `09-midi` | W [SIM] |
| C6 | Shipped profiles are valid, target only real control ids, and none claims hardware testing | unit `qa/contracts`; e2e `09-midi` | unit **R (passing)** |
| C7 | Keyboard: every default binding reaches its control; play toggles; suppressed in text fields; custom binding persists | e2e `10-keyboard` | W |
| C8 | WebHID devices (S2 MK3 driver) | — | G — no fake WebHID shim yet; HID driver parsing is covered by the controllers module's own unit tests |
| C9 | Real controller behaviour (jog feel, LEDs, latency) | — | M per device (§6) |

### 5.5 Desktop (Stage B)

Stage B (Electron + native addon) is not built yet, so nothing here can be automated today. The same e2e specs are meant to run against the Electron renderer (playwright-core `_electron` or CDP). That needs the `AppContext` to be exposed the same way.

| # | Criterion | Test | Status |
|---|---|---|---|
| S1 | Native engine implements `IAudioEngine` — all audio e2e specs pass unchanged | e2e suite against Electron | G (blocked on Stage B) |
| S2 | ASIO / CoreAudio / WASAPI multi-output; buffer sizes; round-trip latency ≤ target | §6 loopback | M |
| S3 | Native MIDI/HID hot-plug, sysex, clock out | §6 | M |
| S4 | Native file paths, relink, large libraries (10k+ tracks) | §6 + scripted import | M / G |
| S5 | Packaging, auto-update, crash recovery | §6 | M |

## 6. Manual / hardware procedures (fill in `COMPATIBILITY.md` only from these)

Record for each run: date, tester, OS, browser/app version, device firmware, and the raw result.

1. **Output latency (loopback):** connect output → input with a cable. Play `click_120.wav` and record the input (any DAW, or the app's mic input). Latency = recorded onset − expected click time (clicks are at exact samples, listed in `truth.json`). Repeat at each buffer size.
2. **Controller (per device):** device recognised by its profile; every mapped control does what the profile says; jog in vinyl/CDJ mode; pitch fader direction and range; LEDs follow state; unplug/replug mid-playback; MIDI → audio latency (record the button click with a mic next to the speaker). Use `docs/hardware/<vendor>.md` → "How to verify on real hardware".
3. **Multi-output:** 4-channel interface. Master on 1/2 and phones on 3/4. PFL on deck 1 and fader down: deck 1 is heard on 3/4 only. Then the second-device phones fallback: measure its extra latency.
4. **Soak on real hardware:** `NEXUS_SOAK=1 NEXUS_SOAK_URL=…` with the headed browser and a real interface for 30 min.

## 7. Known test-environment limits

- Headless Chrome gives a 2-channel fake output at 44.1 kHz (`setSinkId` unavailable). Multi-output and device selection are manual only.
- The output tap patches `AudioNode.prototype.connect` to observe connections to `AudioContext.destination`. It sees what the app sends to the device, not post-device processing.
- `--use-fake-device-for-media-stream` gives a synthetic microphone (beep). Mic/external-input tests are not written yet (G).
- Spec timing uses wall-clock sleeps. State is published at about 60 Hz, so state-based tolerances include about 20 ms of jitter. The sample-accurate checks use the output audio instead.
