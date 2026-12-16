# Controllers: browser limits and the native plan

## Web MIDI
| Browser | Web MIDI | Notes |
|---|---|---|
| Chrome / Edge / Opera (desktop) | yes (Chrome 43+, Edge 79+) | Since Chrome 124, **every** MIDI access shows a permission prompt, not only SysEx access [2]. |
| Firefox | yes (108+) | Firefox gates MIDI behind a site-permission flow. Expect an extra prompt. |
| Safari (macOS / iOS) | **no** | Not implemented in WebKit [1]. The app shows "Web MIDI not available". |
| Chrome Android | yes | |

- **SysEx:** `init()` requests `{ sysex: true }` first and retries with `{ sysex: false }` if that is refused. The result is reported as `sysex: false`. Profiles whose `initMessages` contain SysEx then cannot initialise the device. Normal notes/CCs still work.
- **Port pairing:** Web MIDI exposes inputs and outputs separately. We pair them by name (with "In"/"Out" stripped) and manufacturer. Identical devices get `#2`, `#3` ids in enumeration order, so **two identical units may swap bindings between sessions.**
- **Timing:** messages carry `timeStamp` (performance.now base). Input dispatch runs on the main thread, so a busy UI frame (long tasks) delays control input. Keep the UI under 16 ms per frame.
- **Running status:** Web MIDI delivers complete messages. `MidiStreamParser` handles running status for raw streams (native/serial). `sendMidi` rejects running status because Web MIDI's `send()` does.

## MIDI clock out jitter
The clock (24 ppqn) uses a 25 ms JS timer that schedules each tick up to 100 ms ahead,
with explicit `MIDIOutput.send(data, timestamp)` times. The browser's MIDI backend, not the
JS timer, times the send. Residual limits:
- Send accuracy depends on the browser's OS MIDI backend (CoreMIDI, WinMM/WinRT, ALSA). It has **not been measured on hardware here.** Measure it with an external clock monitor before relying on it. Background tabs throttle timers to ≥1 s, so **clock out is unusable from a hidden tab** (the 100 ms lookahead runs dry).
- The engine publishes the master beat phase at UI rate (≈60 Hz) with its own latency. The scheduler corrects phase gradually (25 % of the error per wake-up), so a constant phase-report latency becomes a constant offset, not drift.
- Tempo changes take effect after the lookahead (≤100 ms).
- Clock **in** (sync to external clock) is not implemented. Clock messages are parsed and shown in the monitor.

## WebHID
- **Chromium only** (Chrome/Edge/Opera 89+), desktop [3][4]. Firefox and Safari have no WebHID.
- `requestHidDevice()` **must run inside a user gesture** (click). The UI must call it from a button handler. Granted devices are re-opened on later visits through `navigator.hid.getDevices()`.
- Chrome blocks **protected usages** (keyboards, mice, gamepads, FIDO, etc.) [4]. A controller exposing only such collections cannot be opened.
- Output reports are padded to the length declared in the report descriptor. If the descriptor does not declare it, the layout's `length` is used.
- **Unknown HID devices:** the generic driver exposes raw bytes, bits and 8-bit counters for learning. Multi-byte values (16-bit knobs) and packed counters (nibbles, 10-bit jog counters) need a layout JSON (`HidLayout`) with the right offsets and masks.
- Vendor HID protocols are only implemented where a public layout exists: the S2 MK3, from Mixxx. Jog screens, motorised platters and display bulk endpoints (NI S4 MK3, Pioneer DDJ-1000 jog screen over HID) are **not implemented.**

## Exclusive access
- On **Windows** (classic WinMM MIDI), a MIDI port opened by another application (rekordbox, Serato, Traktor, a DAW) usually cannot be opened by the browser. The port shows but stays silent, or fails to open. macOS and Linux (ALSA) allow sharing.
- HID devices claimed by vendor software (e.g. Traktor) fail `open()`. The error is logged and the device stays unbound. Close the other app and re-plug.
- Pioneer DDJ units must be power-cycled when switching between DJ software (see docs/hardware/pioneer-ddj.md).

## No raw USB
The browser cannot use raw USB endpoints (WebUSB is limited, and vendor interfaces are usually claimed by the OS driver). So we have no USB bulk-transfer displays, no proprietary non-HID/non-MIDI protocols, and no firmware utilities. Audio interfaces on controllers work only through the OS audio driver (see audio LIMITATIONS).

## Native plan (Stage B, Electron)
`IControllerManager` keeps the same API. Only the transports change:
| Browser transport | Native replacement (Electron main process, N-API addon) |
|---|---|
| Web MIDI | **RtMidi**: all ports, no permission prompts, SysEx always available, virtual ports (macOS/Linux), shared access where the OS allows, high-resolution timestamps. Clock out is scheduled from a native high-priority thread (sub-ms jitter). |
| WebHID | **hidapi**: any HID interface including protected usages (with OS permission), feature reports, no user-gesture requirement, report-ID handling identical to Mixxx (so layouts port 1:1). |
| (none) | **libusb**: bulk endpoints for jog/mixer displays (NI S4 MK3, Pioneer jog screens) and vendor modes. On Windows this needs WinUSB binding. |

Data flow: main process → `MessagePort` → renderer. `MidiStreamParser` handles RtMidi byte
streams (running status). The mapping engine, profiles, learn and feedback run unchanged in
the renderer. `ControllerDeviceInfo.transport` becomes `native-midi` / `native-hid`.

## Sources
1. https://caniuse.com/midi
2. https://developer.chrome.com/blog/web-midi-permission-prompt
3. https://caniuse.com/webhid
4. https://developer.chrome.com/articles/hid
