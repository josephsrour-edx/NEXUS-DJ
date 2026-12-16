# Controller mapping: model, profiles, learn

Public API: `src/controllers/index.ts`. Engine: `src/controllers/mapping/engine.ts`.

## Pipeline
```
Web MIDI port ─► classifyMidi ─► onMessage (monitor) ─► Cc14Pairer ─► MappingEngine ─► registry.dispatch
WebHID report ─► onMessage ─► IHidDriver.parse (fields) ───────────────► MappingEngine ─► registry.dispatch
registry.watch ─► MappingEngine feedback ─► FeedbackQueue (dedupe + rate limit) ─► MIDI out / driver.encodeOutput ─► sendReport
```
While a learn listener is active (`startLearn`), dispatch is suppressed and captures are emitted.

## Semantics
- **Layers:** `''` is the base layer. Entries in an *active* non-base layer shadow base entries with the same source. A release always goes to the control its press engaged, even if shift was released first.
- **Modifiers:** a source (MIDI or `hidField`) toggles or holds a layer. A modifier's source is consumed (conflict detection flags mappings on it).
- **Deck remap:** `deckRemap` keys and values are **1-based** deck numbers. While the layer is active, `deck.N.*`, `mixer.N.*` and `pads.N.*` targets are rewritten with `withDeck`. Feedback re-subscribes so LEDs show the remapped deck.
- **Buttons:** press edges only (note-on > 0, CC ≥ 64, HID 1). `buttonMode` overrides: `momentary` on a toggle control flips on press and again on release; `toggle` on a momentary control latches 1/0; `trigger` sends press only.
- **Absolute:** `inMin/inMax` are raw units (0..127, 0..16383; 0..1 for HID). Then `invert`, then `outMin/outMax`. `softTakeover` uses pickup: it engages when the control reaches or crosses the software value, and re-arms when another source moves it.
- **Relative:** `encoder` decodes CCs (`twos-complement`, `sign-bit`, `offset-64` = `binary-offset`, `inc-dec-notes` = each press is +1, use `invert` on the "dec" entry). An absolute knob without `encoder` driving a relative control sends value differences.
- **Jog:** steps × `sensitivity` / `ticksPerRev` = revolutions (default ticksPerRev 128: calibrate with `calibrateJog`). `touch` (MIDI) or `hidTouch` (HID) sets `ControlInput.touch` and drives the sibling `deck.N.jog_touch` control.
- **14-bit:** declare `{type:'cc14', number: msb, lsbNumber}`. The pairer holds the first half for 8 ms and learns the device's MSB/LSB order.
- **Feedback:** `feedback.kind 'led'` sends on/off values; `'value'` scales 0..1 to 0..127 / 0..16383. HID uses `hidFeedback` (module extension). Identical messages are never re-sent. Bursts are coalesced (latest value wins, ≤32 messages per 10 ms).

## Profiles
- Stored under settings key `controller.profiles` (`{schemaVersion, profiles, backups}`). Device bindings are under `controller.bindings` (key = transport:manufacturer:name, or hid:vid:pid:name; `null` = explicitly unbound).
- Export envelope: `{format:'nexus-dj-controller-profile', schemaVersion:1, profile}`. Import also accepts bare profiles (schema 0) and migrates them.
- Every save keeps the previous version (the last 5) → `listBackups` / `restoreBackup`.
- Recognition order: explicit binding → VID:PID → name regex. Ties go to the higher `support` level, then user profiles.
- Built-ins (JSON in `src/controllers/profiles/`): `generic-midi`, `generic-hid`, `template-2deck-4deck`, `casio-xw-dj1` (documented-protocol), `ni-traktor-s2-mk3` (documented-protocol, HID). Editing a built-in saves a user copy that shadows it. Deleting that copy reverts to the shipped version.

## Learn session (UI flow)
```ts
const s = controllers.createLearnSession(profileId);
s.listen(cap => show(cap.analysis));           // user moves a control
const { conflicts } = s.selectControl('deck.1.play', { feedback: true });
s.assign({ replaceConflicting: true });
const stop = s.test((id, input) => flash(id, input));   // dry run (or { live: true })
stop(); await s.save();
```
