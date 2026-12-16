# UI limitations (Stage A)

Known gaps in `src/ui`. Each is either worked around or waiting on an interface request (see `docs/INTERFACE_REQUESTS.md`, "From UI").

- **Recorder download** only appears when recording is stopped with the UI STOP button. Stops from `app.record` or a controller are shown, but no Blob reaches the UI. Use *Recover…* to retrieve the take.
- **Direct API calls where no control id exists** (these actions cannot be MIDI-mapped):
  - `IDeck.seek` for overview click/drag, waveform scrub while paused and the grid editor;
  - `ISampler.setSlot` for per-slot mode/sync/volume/pitch;
  - `IEffects.setSlot` for the type `<select>` and presets;
  - `IRecorder.start/stop` for the format/bitrate and the Blob.
- **Pad labels** (rolls, jumps, key shift, sampler slot) are computed by the UI unless the app provides `getPadInfo`.
- **Cue colour/label edits** are kept as a UI override and saved via `library.saveCues` when `IDeck.updateCue` is missing. The engine's cue objects are not mutated.
- **Trim** assumes 0 dB = 2/3 (range −24..+12 dB).
- **Beat-jump / loop size readouts** show the last value the UI dispatched unless `DeckState` exposes the sizes.
- **Small screens:** below about 230 px of deck height or 660 px of deck width, secondary rows are hidden:
  - key/jump rows;
  - pitch fader at very short heights;
  - recorder time in compact mixer.

  All of these actions remain reachable through the keyboard/MIDI controls and the other layouts.
- **Performance numbers:**
  - Measured in the harness: UI JS cost ≈ 0.9–1.9 ms/frame, shown live in the status bar.
  - The headless Chrome frame interval (median 20.8 ms) uses software compositing and says nothing about real 60 Hz behaviour.
  - Real-GPU profiling with 4 playing decks has not been done.
- **Hardware:** no controller was tested. The MIDI learn and inspector UI were checked only against the stub controller manager in the harness.
- **Artwork** shows only when the library supplies it. There is no fallback fetching.

## Visual harness
`tests/ui-harness/` (dev only, stub AppContext, synthetic waveforms):

1. Start the server: `npx vite --port 5180`.
2. Open `/tests/ui-harness/index.html?mode=pro&layout=four-deck&play=1`.
3. Take screenshots: `node tests/ui-harness/shoot.mjs docs/ui/screenshots`.
4. Run the smoke test: `node tests/ui-harness/interact.mjs`.

Screenshots are in `docs/ui/screenshots/`.
