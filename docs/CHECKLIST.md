# NEXUS DJ — Central development checklist

Status legend: [x] done with evidence · [~] implemented, needs real-hardware/real-music validation · [ ] not started

## Phase 1 — Research & architecture
- [x] Technology selection, module boundaries, shared contracts (`docs/ARCHITECTURE.md`, `src/core/*`)
- [x] Control-id catalog (459 audio ids + app/pads/UI ids) — verified by unit test against the doc
- [x] Native integration points + Stage B plan (`docs/native/`)
- [x] Controller hardware research (`docs/hardware/`)

## Phase 2 — Foundation
- [x] HTML app shell, layouts, settings, local database, configuration persistence

## Phase 3 — DJ engine
- [x] 4 independent decks (AudioWorklet player), mixer, crossfader A/B/THRU, routing graph — e2e 03, 06
- [x] Waveforms from real analysis (RGB / 3-band / mono, overview + scrolling)

## Phase 4 — Advanced DJ features
- [x] Beat grids (variable tempo), BPM, key, sync (tempo + phase), quantize — e2e 02, 04
- [x] Hot cues, memory cues, saved loops, loops/rolls/beat jump, sample-accurate (≤ 1 quantum) — e2e 05
- [x] Slip, reverse, brake, spin-back, vinyl/CDJ jog, scratch, censor, key lock, key shift — unit + e2e

## Phase 5 — Controllers
- [x] Web MIDI engine (all message types, 14-bit, clock out), MIDI Learn, universal mapping, layers, deck remap — unit + e2e 09 [SIM]
- [x] HID layer, generic HID learn, documented S2 MK3 driver — unit [SIM]
- [x] Profiles: save/import/export/duplicate/backup/auto-recognition
- [~] Casio XW-DJ1 profile from Casio's MIDI chart — needs the real device
- [~] Pioneer DDJ-1000 — Generic MIDI + Learn; dedicated profile needs the device / Pioneer's message list

## Phase 6 — Advanced performance
- [x] 17 effects, 2 FX units × 3-slot chains, beat sync, channel/master routing — e2e 07
- [x] Performance pads (8 modes), sampler (16 slots), recorder WAV/MP3 + crash recovery — e2e 08

## Phase 7 — Library & reliability
- [x] Import, tag parsers (MP3/WAV/AIFF/FLAC/M4A/OGG/Opus), playlists, smart lists, history, duplicates, missing files, relink
- [x] Backups, integrity check, crash recovery, export/import — unit + e2e 11
- [~] Long-session stability — 30-minute soak on a production build with stems on all 4 decks: all decks played throughout, heap flat, 0 errors, 11 watchdog glitches under load on a headless VM (see KNOWN_BUGS). Real-hardware soak pending

## Phase 8 — HTML feature completion
- [x] Full integration; e2e 193/193 and unit 476/476 passing (2026-12-16)
- [ ] Resolve pending interface requests (`docs/INTERFACE_REQUESTS.md`)
- [ ] Manual validation in headed Chrome on macOS and Windows with real music, a real sound card and real controllers (TEST_PLAN §6)

## Phase 9 — Desktop conversion (Stage B) — NOT STARTED (gated on Phase 8)
## Phase 10 — Hardware validation & release — NOT STARTED
