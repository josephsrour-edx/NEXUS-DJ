# NEXUS DJ — Compatibility matrix

Owner: QA. Last reviewed: 2026-12-17, after the live-set hardening pass. Full e2e run on the production build (`run.mjs --preview`): 205/205 passing in headless Chrome (Linux); 509 unit tests passing.

**Rules for this file.** It must stay honest. A cell changes only when there is evidence, and the evidence is written in the Notes/Evidence column.
- **Implemented**: code exists in the module and its own unit tests pass. This says nothing about the integrated app.
- **Tested in simulation**: passes automated tests with simulated inputs. That means the fake Web MIDI device, generated audio fixtures, or Node tests with fake-indexeddb. Name the test.
- **Tested on real hardware**: a manual run from `docs/TEST_PLAN.md` §6 on a real device. Record the date, OS, browser and firmware. **Nothing is tested on real hardware yet.**
- **Partially supported**: works with documented limits (see LIMITATIONS.md of the module).
- **Unsupported**: not possible or not planned in this stage.

Legend: ✅ yes (with evidence) · 🟡 passes with a caveat (see notes) · ⏳ pending (not verified yet) · ❌ no · — not applicable

## 1. Features (Stage A, browser)

| Feature | Implemented | Tested in simulation | Tested on real hardware | Partially supported | Unsupported | Notes / evidence |
|---|---|---|---|---|---|---|
| BPM detection (constant tempo) | ✅ | ✅ Node unit: `qa/dsp-vs-truth` 7/7 within ±0.1 BPM | — | | | in-app worker path ✅ e2e `02` (all fixtures, incl. MP3). Real music (2026-12-16, e2e `13`): Vibe Ace 130.0, Choice 136 (librosa 136.02); ambiguous material (a 5 s trumpet loop, a 177/89 BPM pop song) can land on a different metrical level, as with librosa |
| Beat grid phase + downbeat | ✅ | ✅ Node unit: ±10 ms, downbeat exact | — | | | |
| Variable-tempo grid | ✅ | ✅ Node unit: 120→126 fixture | — | | | |
| Key detection | ✅ | ✅ Node unit: 8/8 keys (4 relative pairs) | — | | | |
| Loudness / auto-gain (approx. R128) | ✅ | ✅ Node unit: −20 dBFS sine ±0.5 LU; drums vs BS.1770 reference ±0.5 LU | — | | | |
| Silence detection | ✅ | ✅ Node unit | — | | | |
| Waveform summary | ✅ | ✅ Node unit (length/bands) | — | | | rendering not tested |
| Import WAV/AIFF/FLAC | ✅ | ✅ Node unit: `qa/library-vs-fixtures` | — | | | Chrome decode path ✅ e2e `02` |
| Import MP3/M4A/OGG/Opus (tags) | ✅ | ✅ Node unit (tag parsing only) | — | | | Chrome decode ✅ e2e `02` (MP3); other codecs depend on the browser |
| Tag reading (INFO, ID3 v2.3/2.4 UTF-16, AIFF, Vorbis, MP4, artwork) | ✅ | ✅ Node unit | — | | | |
| Library persistence / playlists / smart lists / history | ✅ | ✅ Node unit (fake-indexeddb, new instance = reload) | — | | | real page reload ✅ e2e `11` |
| Backup / restore / export / import / integrity | ✅ | ✅ Node unit | — | | | |
| Missing-file relink (File System Access) | ✅ | ✅ Node unit (fake handles, fingerprint relink) | — | | | needs manual run in Chrome |
| Control catalog registered by audio | ✅ | ✅ Node unit with stub engine (`qa/contracts`) | — | | | full app ✅ e2e `01` |
| 4-deck playback, pitch, key lock, key shift | ✅ | ✅ e2e `03` | ❌ | | | |
| Sync (tempo + phase) | ✅ | ✅ e2e `04`; real music e2e `13`: median phase error 0.000 beats (max 0.019) over 15 s at +4 % | ❌ | | | |
| Cues, hot cues, loops, rolls, beat jump (≤ 1 render quantum) | ✅ | ✅ e2e `05`; loop seam click-free on real music (unit `audio/loop-seam`, e2e `13`) | ❌ | | | |
| Mixer: faders, trim, EQ/kill, filter, crossfader | ✅ | ✅ e2e `06` | ❌ | | | |
| Headphone cue (PFL) | ✅ | ✅ e2e `06` (bus level only) | ❌ | | | device-level phones routing: manual only |
| Multi-output (booth / phones pairs / second device) | ✅ | ❌ (headless Chrome has 2 ch) | ❌ | | | |
| Effects (17 types) | ✅ | descriptors ✅ Node unit; audio ✅ e2e `07`; real music e2e `13` (filter depth, brake, Echo Freeze hold, tails silent after off) | ❌ | | | |
| Recorder WAV 16/24/32f, crash recovery | ✅ | ✅ e2e `08` | ❌ | | | |
| Recorder MP3 | ✅ | ✅ e2e `08` (if offered) | ❌ | | | |
| Keyboard shortcuts | ✅ | ✅ e2e `10` | ❌ | | | |
| Stem separation (vocals / drums / bass / melody) | ✅ | ✅ e2e `12` (real song, dev and production build) | ❌ | | | production build was broken before 2026-12-16 (hung at 0 %), fixed; CPU (WASM) ≈ 0.4–0.7× real time on a 4-core VM; WebGPU path not run |
| 30-min stability (no dropouts / leaks) | ✅ | 🟡 `soak.mjs` 30 min, 4 decks + stems on all decks, production build (2026-12-16): all decks played throughout, heap −1.1 MB, 0 errors, 11 watchdog glitches | ❌ | ✅ | | glitches only under the soak's load on a 4-core headless VM (idle: 0 in 8 min; playing with no control moves: 0 in 7 min; each control alone: 0). Needs a run on real hardware |
| UI: Simple (2-deck) and Pro (4-deck) — no dead controls | ✅ | ✅ `tests/e2e/tools/ui-audit.mjs`: Simple 75 and Pro 224 clickable controls, each has an effect, none unbound, 0 errors | ❌ | | | knobs/faders not covered by the audit (they are by e2e `06`) |
| Output latency | ✅ (reported via getStats) | ❌ | ❌ | | | loopback procedure in TEST_PLAN §6 |
| Desktop (Electron + native engine) | ❌ | ❌ | ❌ | | Stage B | see `docs/native/STAGE_B_PLAN.md` |

## 2. Controller transport features

| Feature | Implemented | Tested in simulation | Tested on real hardware | Partially supported | Unsupported | Notes / evidence |
|---|---|---|---|---|---|---|
| Web MIDI device detection, hot-plug | ✅ | ✅ e2e `09` [SIM] | ❌ | | | |
| MIDI learn (note / CC / pitch bend) | ✅ | ✅ e2e `09` [SIM] | ❌ | | | |
| LED / feedback output | ✅ | ✅ e2e `09` [SIM] | ❌ | | | |
| 14-bit (pitch bend) | ✅ | ✅ e2e `09` [SIM] | ❌ | | | 14-bit CC pairs: not covered yet |
| Relative encoders / jog | ✅ | ✅ Node unit: all 5 encoder modes, jog calibration (controllers) | ❌ | | | controllers module unit tests only |
| Profile import / export / conflicts | ✅ | ✅ e2e `09` [SIM] | ❌ | | | |
| WebHID | ✅ | ✅ Node unit with simulated WebHID (S2 MK3 layout path, generic HID learn); no in-browser shim | ❌ | | | |
| MIDI clock out | ✅ | ✅ Node unit: start on beat, 24 ppqn timestamps; browser jitter unmeasured | ❌ | | | |
| Sysex | ✅ | fake device allows sysex (selftest) | ❌ | | | |

## 3. Controllers

Profile support levels come from the profile's `support` field. The `qa/contracts` unit test fails if any profile claims `tested-on-hardware`.

| Controller | Profile / support level | Implemented | Tested in simulation | Tested on real hardware | Partially supported | Unsupported | Notes |
|---|---|---|---|---|---|---|---|
| Any class-compliant MIDI controller | `builtin.generic-midi` (generic, learn) | ✅ profile valid (unit) | ✅ e2e `09` [SIM] | ❌ | | | |
| Any HID controller (raw fields) | `builtin.generic-hid` (generic) | ✅ profile valid (unit) | ❌ | ❌ | | | |
| 2-deck controller → 4 decks template | template (generic) | ✅ profile valid (unit) | ❌ | ❌ | | | |
| Casio TRACKFORMER XW-DJ1 | documented-protocol, 36 mappings | ✅ profile valid, ids exist (unit) | ❌ | ❌ | | | from Casio's MIDI implementation chart; `docs/hardware/casio-xw-dj1.md` |
| Native Instruments Traktor Kontrol S2 MK3 (HID) | documented-protocol, 92 mappings | ✅ profile valid, ids exist (unit) | ❌ | ❌ | | | layout from Mixxx's open-source script |
| Pioneer DJ DDJ-1000 | none (generic + learn) | ❌ | ❌ | ❌ | | | `docs/hardware/pioneer-ddj.md` |
| Denon DJ MC7000 | none (generic + learn) | ❌ | ❌ | ❌ | | | |
| Hercules DJControl Inpulse 500 | none (generic + learn) | ❌ | ❌ | ❌ | | | |
| Numark Mixtrack Pro FX | none (generic + learn) | ❌ | ❌ | ❌ | | | |
| Reloop Terminal Mix / Mixon 4 | none (generic + learn) | ❌ | ❌ | ❌ | | | |
| Akai AMX / AFX | none (generic + learn) | ❌ | ❌ | ❌ | | | |

## 4. Browsers / platforms

| Platform | Status | Evidence |
|---|---|---|
| Chrome (Linux, headless) | production build e2e 205/205 passing (2026-12-17) | `tests/e2e/results/last-run.json` |
| Chrome / Edge (desktop, headed) | ❌ not run | |
| Firefox / Safari | ❌ not run (no Web MIDI/WebHID in Safari; no WebHID in Firefox) | |
