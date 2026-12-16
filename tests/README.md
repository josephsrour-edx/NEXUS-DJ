# NEXUS DJ tests

| What | Command | Needs |
|---|---|---|
| Generate fixtures (≈180 MB, gitignored) | `node tests/fixtures/generate.mjs` | Node 18+. ffmpeg optional (MP3/M4A/OGG/Opus variants and an independent decode check) |
| Quick fixtures (shorter files) | `node tests/fixtures/generate.mjs --quick [--no-ffmpeg] [--out DIR]` | |
| All unit tests | `npx vitest run` | |
| QA cross-module unit tests | `npx vitest run tests/unit/qa` | fixtures (generated automatically into a temp dir if missing) |
| E2E (all specs) | `node tests/e2e/run.mjs` (= `npm run test:e2e`) | `/usr/bin/google-chrome` (or `CHROME_PATH`) |
| E2E subset | `node tests/e2e/run.mjs --spec 05` · `--grep "hot cue"` | |
| E2E against a production build | `node tests/e2e/run.mjs --preview` | runs `vite build` first |
| E2E against a running server | `node tests/e2e/run.mjs --url http://127.0.0.1:5173` | |
| List specs/tests | `node tests/e2e/run.mjs --list` | |
| 30-min soak | `NEXUS_SOAK=1 node tests/e2e/soak.mjs` (`NEXUS_SOAK_MINUTES=5` for a short run) | |

Other e2e flags: `--headed` (needs a display), `--no-fake-devices` (no `--use-fake-device-for-media-stream`), and `--real-midi`. `--real-midi` turns off the MIDI shim and grants the MIDI permission, so a real controller can be tested by hand. A run with this flag is the only kind that may count as hardware evidence.

## Layout

```
tests/
  fixtures/
    generate.mjs           deterministic fixture generator → fixtures/audio/*.{wav,aiff,flac,mp3,m4a,ogg,opus} + truth.json
    lib/audio-io.mjs       dependency-free WAV/AIFF/FLAC/ID3/PNG writers + parsers (Node and browser)
  unit/qa/                 cross-module Vitest suites (guarded: skip while a module's index.ts is missing)
    lib/fixtures.ts        fixture loading, PCM decode, guarded module import
    lib/reference-dsp.ts   independent BS.1770 / Krumhansl / autocorrelation references
  e2e/
    run.mjs                runner entry (server + Chrome + specs). Results → e2e/results/last-run.json
    soak.mjs               opt-in 30-min soak
    lib/runner.mjs         describe/it/expect/hooks; pass · fail · BLOCKED · skip
    lib/harness.mjs        vite server, Chrome launch, per-spec context, /__fixtures/ route, console capture
    lib/spec-utils.mjs     tolerances (TOL), neutral mixer, loaders
    lib/control-catalog.mjs  the ARCHITECTURE control-id catalog as data
    lib/inpage/*.mjs       init scripts: fake Web MIDI, output tap, window.__qa helpers
    specs/NN-*.spec.mjs    00 harness self-test … 11 library persistence
```

## Fixtures and `truth.json`

Every file has an entry with its ground truth: `bpm`, `grid` (first beat, downbeat, tempo anchors), `key` (tonic/mode/Camelot/Open Key), `lufs`, `peakDb`, `audioStartSec`/`audioEndSec`, `tags`, `hasArtwork`, and `durationTolerance` for lossy codecs. Highlights:

- `drums_{90,120,124,128,140,174}.wav`: 60 s. Kick on every beat with an accented downbeat, claps on 2/4, hats. First beat at 0.1 s.
- `tempo_change_120_126.wav`: 120 BPM for 64 beats, then 126 BPM.
- `key_{C,Am,G,Em,F,Dm,Bb,Fsm}.wav`: chord progressions with harmonics and bass. The set includes relative major/minor pairs on purpose.
- `sine_1k_-20dBFS.wav`: −20.0 LUFS (BS.1770, stereo in phase). `sine_440.wav` is for pitch and key lock.
- `silence_padded.wav`: 3 s of digital silence at the start and 5 s at the end. `stereo_channel_id.wav`: 500 Hz left only, then 1 kHz right only, then both.
- `click_120.wav`: sample-exact clicks (indices in `truth.json`) for cue and latency work.
- `timecode_quadrature.wav`: L = sin and R = cos at 20.5 Hz. `atan2(L, R)` recovers the playback position (mod 48.8 ms) with sub-sample precision from the **output audio**. The e2e cue and loop accuracy tests use it.
- Format/tag variants: RIFF INFO, RIFF `id3 ` (UTF-16, APIC), AIFF NAME/AUTH and `ID3 `, 24-bit, float, mono, 48 kHz, and a verbatim FLAC written in pure JS. With ffmpeg there are also MP3 (CBR ID3v2.3 + art, VBR ID3v2.4), FLAC + art, M4A + art, OGG and Opus.
- Broken: `broken_truncated.wav`, `broken_random.mp3`, `empty.wav`.

The generator checks every file it writes: it parses the headers back with its own parser, and when ffmpeg is present it also runs ffprobe and a full ffmpeg decode. `tests/unit/qa/fixtures.test.ts` then checks the truth with independent reference DSP.

## E2E conventions

- Tests talk to the app only through `window.__nexus` (the `AppContext`, which dev/test builds expose), real DOM keyboard events and the fake MIDI device. Specs use `s.eval(fn)`. That function returns **BLOCKED** when the app or an API is missing, instead of failing with a TypeError.
- Any `console.error` or uncaught exception during a test fails that test, unless the test allowed it with `s.allowConsoleErrors(/…/)`.
- Fixtures are served at `/__fixtures/<name>` by a Playwright route, with the `Cross-Origin-Resource-Policy` header. This works in dev and in preview mode.
- **Fake MIDI** (`lib/inpage/fake-midi.mjs`): `window.__fakeMidi.addDevice({name})`, `.send(name, bytes)`, `.sent(name)`, `.unplug(name)`, `.replug(name)`. Like Chrome, it keeps disconnected ports in the maps (`removeOnUnplug` option). Specs that use it are marked `{ simulation: true }` and print `[SIM]`. Their results are "tested in simulation", never hardware evidence.
- **Output tap** (`lib/inpage/audio-tap.mjs`): `window.__qaTap.record(ms)` returns the exact samples the app sent to `AudioContext.destination`.
- Exit code: 0 = all passed · 1 = any failure · 2 = no failures but some BLOCKED.

## Current state

The specs `01`–`11` were written against the contracts before integration. Until the architect exposes `window.__nexus`, they report **BLOCKED**. `00-harness-selftest` passes now. See `docs/TEST_PLAN.md` for the criterion → test mapping and the tolerances.
