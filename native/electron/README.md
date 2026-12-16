# native/electron: Electron main process and preload (Stage B, not started)

- `main.ts`:
  - Window creation: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `backgroundThrottling: false`.
  - Menus, dialogs, `powerSaveBlocker`, auto-update (`update-electron-app`, static storage).
- `supervisor.ts`: spawns `native/host` with `utilityProcess.fork`. It hands
  `MessageChannelMain` ports to the host and the renderer (`SupervisorEvent`
  `engine.port`) and restarts with `SUPERVISOR_POLICY` from
  `native/bridge/protocol.ts`.
- `fs-service.ts`: implements `FsRequestMap` with the path allow-list.
- `permissions.ts`: session permission handlers (`midi`, `midiSysex`, `hid`, `media`) for Compatibility mode (Web MIDI/HID fallback).
- `preload.ts`: exposes `window.nexusNative` (`fs: NativeFsApi`, the engine port hand-off). Nothing else.
