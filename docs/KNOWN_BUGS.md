# Known bugs and gaps (open)

Last updated 2026-12-16. Evidence-based; add the test or reproduction for each.

## Audio
- Limiter overshoots ≈ +0.1 dB (not a true brickwall). Native engine will use a look-ahead limiter.
- WSOLA key lock smears transients beyond ±25 % tempo.
- Beat-synced FX (trans, roll) start their rhythm when engaged, not on the grid: the FX contract has no beat-phase reference yet (interface request).
- WAV recordings capped at 4 GB (RF64 not implemented). MP3 recording only at ≤ 48 kHz.
- Without cross-origin isolation (no SharedArrayBuffer), deck.load transfers the PCM and worklets post small state objects at ≤ 60 Hz.
- Multichannel outputs, device switching and unplug recovery: implemented, not yet verified on real sound cards.

- Soak (2026-12-16, production build, headless Chrome on a 4-core Linux VM, 4 decks playing 9 min): 2 dropouts reported by the watchdog, heap growth 1.7 MB, 0 errors. Headless Chrome has no real audio device, so this may be harness noise; needs a 30-min run on real hardware to confirm.

## Analysis
- Accuracy measured only on synthetic fixtures; no labelled real-music set yet.
- Minor progressions with identical pitch content to the relative major (e.g. i-VI-III-VII) report the relative major (same Camelot number).
- Gradual tempo drift: worst beat error 17.5 ms on a 120→126 BPM ramp.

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
