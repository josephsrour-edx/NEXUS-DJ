# Limitations (index)

Every module documents what the browser cannot do and the native replacement:
- Audio: `docs/audio/LIMITATIONS.md` — no ASIO/exclusive mode, browser output latency (typically 10–40 ms), multichannel routing depends on the OS exposing all channels, `setSinkId` only in Chromium, autoplay gesture, background-tab throttling. Native: CoreAudio / ASIO / WASAPI engine (Stage B).
- DSP/analysis: `docs/dsp/LIMITATIONS.md`, `docs/dsp/ANALYSIS.md` — validated on synthetic signals; downbeat/phrase labels are heuristics; one key per track; 4/4 only.
- Controllers: `docs/controllers/LIMITATIONS.md` — Web MIDI needs Chromium/Firefox (not Safari), sysex needs permission, WebHID is Chromium-only and needs a user gesture per device, no raw USB (no jog screens / USB bulk displays), devices can't be shared with other apps on Windows. Native: RtMidi, hidapi, libusb.
- Library: `docs/library/LIMITATIONS.md` — File System Access only in Chromium (other browsers keep copies in IndexedDB), permission re-prompt after restart, storage quota. Native: real file paths, file watching.
- UI: `docs/ui/LIMITATIONS.md`.
- Native design and the browser→native mapping table: `docs/native/STAGE_B_PLAN.md`.
