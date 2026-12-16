# native/addon: `nexus_native.node` (Stage B, not started)

The C++20 Node-API addon (node-addon-api) loaded **only** by the engine host
(`native/host`). It contains:
- The real-time engine (`native/engine/ARCHITECTURE.md`).
- Decoders.
- The recorder writer.
- RtMidi and hidapi transports.

Planned layout (do not create before the HTML milestone):
- `src/`: N-API bindings only (thin). Engine code lives in `native/engine/src`.
- `third_party/`: pinned sources (RtMidi, hidapi, signalsmith-stretch, ASIO SDK, which is **not committed** because of licence terms; fetched in CI).
- `CMakeLists.txt` (cmake-js) or `binding.gyp` (`win_delay_load_hook: true`).
- `prebuilds/<platform>-<arch>/`: prebuildify output.
