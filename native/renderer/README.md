# native/renderer: renderer-side backends (Stage B, not started)

TypeScript classes that implement the shared interfaces on top of the ENGINE port:
- `NativeAudioEngine implements IAudioEngine`. It owns NativeDeck / NativeMixer / NativeEffects / NativeSampler / NativeRecorder mirrors, reads telemetry with `readTelemetry`, and overlays it with `applyDeckTelemetry`.
- Native MIDI/HID transports plugged into the existing `src/controllers` manager (`ControllerDeviceInfo.transport = 'native-midi' | 'native-hid'`).
- A native file source for `src/library` (`TrackSource.kind = 'native'`) over `window.nexusNative.fs`.

`src/app` selects these at composition time when `window.nexusNative` exists.
They must pass the same conformance tests as the WebAudio implementations,
using a mock engine host.
