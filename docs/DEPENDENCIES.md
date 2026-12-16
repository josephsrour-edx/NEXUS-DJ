# Runtime dependencies

| Package | Version | Used by | Why |
|---|---|---|---|
| `@breezystack/lamejs` | ^1.2.7 | `src/audio/workers/mp3.worker.ts` (MP3 recording only) | Browsers have no built-in MP3 encoder. `MediaRecorder` only produces Opus/WebM/AAC, does not let us choose the bitrate reliably, and cannot be streamed into our crash-safe chunk store as plain frames. lamejs is a pure-JS LAME port (LGPL-3.0, about 160 kB, no native code or WASM). It is an ESM fork of `lamejs` with TypeScript types, and it runs only inside a Web Worker, so it never touches the audio thread or the UI thread. WAV recording (16/24/32f) needs no dependency. |

Added by the Audio Engine agent (the brief allowed exactly one dependency). Stage B (native) would use LAME or FFmpeg in C++ instead.
