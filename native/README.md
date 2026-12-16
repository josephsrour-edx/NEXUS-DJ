# native/: Stage B desktop integration

**Status: design and bridge contract only.** Packaging, Electron and native
build systems must not be added before the HTML milestone. Plan:
`docs/native/STAGE_B_PLAN.md`.

```
native/
├── README.md               this file
├── tsconfig.json           type-checks native/** against src/core (npx tsc --noEmit -p native/tsconfig.json)
├── bridge/                 ACTIVE NOW: the IPC contract shared by renderer, host and (mirrored) C++
│   ├── protocol.ts         typed requests/commands/events, errors, FS channel, supervisor events,
│   │                       compile-time guards against src/core/types.ts drift
│   └── telemetry-layout.ts exact 640-byte shared-memory telemetry layout + reader/writer (seqlock)
├── engine/
│   └── ARCHITECTURE.md     C++ real-time engine design (threads, RT rules, deck, stretch, backends, recorder)
├── addon/                  (stub) C++ Node-API addon build: bindings, third_party, prebuilds
├── host/                   (stub) Electron utilityProcess glue: protocol ⇄ addon
├── electron/               (stub) main process, supervisor, fs service, permissions, preload
├── renderer/               (stub) NativeAudioEngine / native transports / native file source
└── installer/              (stub) Forge makers, signing, notarization, update feeds
```

Ownership: Desktop Integration agent (`native/**`, `docs/native/**`,
`tests/unit/native/**`).

Tests: `npx vitest run tests/unit/native`, which covers the telemetry layout,
round trip, seqlock and DeckState overlay.

How Stage A code should stay swap-ready:
1. Talk only to the `src/core/types.ts` interfaces. Never reach into WebAudio
   nodes from UI or app code.
2. Treat `DeckState` and meters as snapshots that may be up to one frame old.
3. Use `TrackSource` rather than assuming a Blob.
4. Never make a UI flow await an engine call that `protocol.ts` classifies as a fire-and-forget command.
