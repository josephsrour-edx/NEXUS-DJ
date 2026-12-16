# native/host: engine host (Electron utilityProcess, Stage B, not started)

Thin JS/TS glue (`process.parentPort`):
- Receives the ENGINE MessagePort.
- Decodes `ToEngine` messages (`native/bridge/protocol.ts`) into `addon.post(...)` calls, and answers requests.
- Batches `midi.in` / `hid.in`.
- Pushes `telemetry.frame` copies at the configured rate.

No DSP and no business logic here. It must stay small enough to audit.
