# Runtime dependencies

| Package | Version | Used by | Why |
|---|---|---|---|
| `onnxruntime-web` | 1.31.1 | `src/stems/stems.worker.ts` (stem separation only) | Runs the htdemucs neural network locally (WebGPU, else multi-threaded WASM SIMD) in a worker. There is no browser-native way to run a 170 MB transformer; ORT Web is Microsoft's official runtime (MIT), loads lazily only when stems are first used, and its .wasm is served by the app itself (offline). Stage B can use onnxruntime-node / native ORT with the same model file. |
| `@breezystack/lamejs` | ^1.2.7 | `src/audio/workers/mp3.worker.ts` (MP3 recording only) | Browsers have no built-in MP3 encoder. `MediaRecorder` only produces Opus/WebM/AAC, does not let us choose the bitrate reliably, and cannot be streamed into our crash-safe chunk store as plain frames. lamejs is a pure-JS LAME port (LGPL-3.0, about 160 kB, no native code or WASM). It is an ESM fork of `lamejs` with TypeScript types, and it runs only inside a Web Worker, so it never touches the audio thread or the UI thread. WAV recording (16/24/32f) needs no dependency. |

Added by the Audio Engine agent (the brief allowed exactly one dependency). Stage B (native) would use LAME or FFmpeg in C++ instead.

## Model data (not an npm dependency of the app)

`public/models/htdemucs.onnx` — Demucs v4 "htdemucs" (4 stems) by Meta AI, ONNX export from the npm package
`demucs@1.0.0` (bakkot/demucs-js). Downloaded by `scripts/fetch-stem-model.mjs` (postinstall / `npm run stems:model`),
verified against pinned SHA-512 (package) and SHA-256 (model) hashes, and gitignored. **Licence note:** the code is
MIT, but that package states the weights are derived from Meta's weights and "made available for personal and research
use only". Fine for personal use; check the weights' licence (or train/export our own) before any commercial release.
