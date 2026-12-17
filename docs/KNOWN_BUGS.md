# Known bugs and gaps (open)

Last updated 2026-12-16 (live-set hardening pass). Evidence-based; add the test or reproduction for each.

## Audio
- Limiter overshoots ≈ +0.1 dB (not a true brickwall). Native engine will use a look-ahead limiter.
- WSOLA key lock smears transients beyond ±25 % tempo.
- Beat-synced FX (trans, roll) start their rhythm when engaged, not on the grid: the FX contract has no beat-phase reference yet (interface request).
- WAV recordings capped at 4 GB (RF64 not implemented). MP3 recording only at ≤ 48 kHz.
- Without cross-origin isolation (no SharedArrayBuffer), deck.load transfers the PCM and worklets post small state objects at ≤ 60 Hz.
- Multichannel outputs, device switching and unplug recovery: implemented, not yet verified on real sound cards.

- Soak (2026-12-16, 30 min, production build, headless Chrome on a 4-core Linux VM, 4 decks looping, stems separated on all 4 while playing, a random control action every 250 ms): **11 short glitches** counted by the dropout watchdog, heap −1.1 MB, 0 errors, all decks playing throughout. Calibration on the same VM: app idle 0 in 8 min; 4 decks + separation without control moves 0 in 7 min; each control type alone for 45 s 0. So the glitches appear only under the combined load (about 1 per 3 min) and could not be pinned to one code path; they may be CPU starvation of headless Chrome's fake audio device. **Must be re-checked on real hardware** (`NEXUS_SOAK=1 NEXUS_SOAK_STEMS=1 node tests/e2e/soak.mjs`, headed, real sound card).
- Starting playback from pause has no fade-in, so pressing PLAY in the middle of a loud passage can click (CDJ-like instant start, kept on purpose; a 1–2 ms ramp is an option).

## Analysis
- Real-music accuracy is checked on a few CC-licensed tracks only (e2e `13`), not a labelled set. Ambiguous material can land on another metrical level (a 5 s trumpet loop tagged 90 BPM reads 121.8; librosa reads 123 too).
- Minor progressions with identical pitch content to the relative major (e.g. i-VI-III-VII) report the relative major (same Camelot number).
- Gradual tempo drift: worst beat error 17.5 ms on a 120→126 BPM ramp.

## Stems
- Separation runs on the CPU (WASM) unless WebGPU is available; ≈ 68 s for 30 s of music on a 4-core VM. The WebGPU path has not been run.
- Model weights licence: personal/research use only (see `docs/DEPENDENCIES.md`); matters for a commercial release.

## Controllers
- Nothing tested on real hardware. The Casio XW-DJ1 and NI S2 MK3 profiles are built from published documentation only.
- Two identical MIDI devices may swap bindings between sessions.
- Learn can't tell sign-bit from offset-64 encoders until the encoder is turned both ways.
- No motorised platters, jog screens or USB displays (needs native USB).
- No MIDI clock input (clock out only).

## UI / app
- Some actions have no control id yet, so they can't be MIDI-mapped: overview seek/scrub, sampler per-slot settings, FX type select and presets, recorder format.
- Custom pad mode uses a default set of loop/beat-jump functions; there is no editor for it in the UI yet (stored in setting `pads.custom`).
- Stopping a recording from a controller downloads the file automatically; the UI download link only appears for the UI STOP button.

## Library
- Not parsed: APEv2 tags, RF64 WAV, FLAC-in-Ogg. Raw `.aac` has no duration until decoded.
- A file whose tags were edited by another app gets a new fingerprint and must be relinked manually.
- Library import/restore replaces the library (a safety backup is taken first); there is no merge mode.

## Pending interface requests
See `docs/INTERFACE_REQUESTS.md` (FX beat-phase reference, FX presets on IEffects, IDeck.updateCue, seek control id, recorder finished event, DeckLoadInfo.source for native, etc.). To be resolved by the architect in the next round.
