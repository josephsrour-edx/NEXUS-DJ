# DSP limitations (browser Stage A)
See also the "Limitations" section of `ANALYSIS.md`.
- Analysis runs synchronously inside a worker. Cancelling a running job means terminating its worker (a fresh worker is spawned). The in-thread Node fallback cannot be interrupted; its result is simply discarded.
- PCM is copied into the worker unless `transferPcm` is set or the PCM is SharedArrayBuffer-backed. A 6-minute stereo track costs about 127 MB of temporary memory per in-flight job. Native plan (Stage B): analyse from the decoded file in the native addon with shared memory.
- FX worklets need `AudioWorklet` (a secure context). Without it, `prepare()` rejects; `roll`, `trans`, `brake`, `bitcrush` and `spiral` are then unavailable, but the native-node effects still work.
- Reverb IR regeneration on a size change runs on the main thread. It is debounced by 120 ms and took about 9 ms for a 0.4 s IR and 40–50 ms for an 8 s IR at 48 kHz (measured in Node). Convolver setup in the browser comes on top of that.
