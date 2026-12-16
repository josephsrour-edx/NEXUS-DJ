# Limitations (index)

Every module documents what the browser cannot do and the native replacement:
- Audio: `docs/audio/LIMITATIONS.md` — no ASIO/exclusive mode, browser output latency (typically 10–40 ms), multichannel routing depends on the OS exposing all channels, `setSinkId` only in Chromium, autoplay gesture, background-tab throttling. Native: CoreAudio / ASIO / WASAPI engine (Stage B).
- DSP/analysis: `docs/dsp/LIMITATIONS.md`, `docs/dsp/ANALYSIS.md` — validated on synthetic signals; downbeat/phrase labels are heuristics; one key per track; 4/4 only.
- Controllers: `docs/controllers/LIMITATIONS.md` — Web MIDI needs Chromium/Firefox (not Safari), sysex needs permission, WebHID is Chromium-only and needs a user gesture per device, no raw USB (no jog screens / USB bulk displays), devices can't be shared with other apps on Windows. Native: RtMidi, hidapi, libusb.
- Library: `docs/library/LIMITATIONS.md` — File System Access only in Chromium (other browsers keep copies in IndexedDB), permission re-prompt after restart, storage quota. Native: real file paths, file watching.
- UI: `docs/ui/LIMITATIONS.md`.
- Stems: separation is not real-time on first load — WebGPU (Chrome/Edge) is typically several times faster than real time, CPU-only roughly 0.5–1× real time (≈ 5–10 min for a 5-min song), and the stem buttons stay disabled until it finishes (the deck plays normally meanwhile; results are cached). Stems use ≈ 35 MB per minute of audio in RAM per deck and in the cache. The model separates 4 stems (no separate piano/guitar). The weights are for personal/research use (see `docs/DEPENDENCIES.md`). Native: ONNX Runtime with DirectML/CoreML, same model.
- Native design and the browser→native mapping table: `docs/native/STAGE_B_PLAN.md`.
