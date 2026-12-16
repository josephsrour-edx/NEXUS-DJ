# NEXUS DJ

Professional four-deck DJ software. **Stage A: browser application** (TypeScript, Web Audio + AudioWorklet, Web MIDI, WebHID, IndexedDB). Fully offline, no accounts, no cloud.
Stage B (native macOS / Windows with CoreAudio / ASIO / WASAPI) is designed in `docs/native/` and starts after the HTML milestone.

## Run it
Requires Node.js 20.19+ (or 22.12+) and Chrome or Edge.
```bash
git clone https://github.com/josephsrour-edx/nexus-dj
cd nexus-dj
npm install
npm run dev          # http://localhost:5173  (use Chrome or Edge for MIDI/HID + File System Access)
npm run build && npm run preview
```
Click the start overlay (browsers need a gesture to start audio). Drag music files or folders onto the browser, double-click a track or press F1–F4 to load decks 1–4.
Controllers: Settings → Controllers. Pick a profile or press **Learn**, move a control, choose the function, save.

### Stems (vocals / drums / bass / melody)
`npm install` also downloads the AI stem model once (~98 MB from the npm registry, 174 MB on disk, into `public/models/`).
If that step was skipped or failed, run `npm run stems:model`. After that, stems work fully offline.
Load a track: the deck plays right away and the **STEMS** row lights up when separation is done (a progress
percentage shows meanwhile; the result is cached, so each song is split only once). Tap a stem to mute it, scroll on it
to change its volume, **ACAP** = vocals only, **INST** = no vocals. Right-click tracks in the library → *Prepare stems*
to split a playlist in advance. Settings → Stems: quality, GPU/CPU, cache size. Separation uses the graphics card
(WebGPU) in Chrome/Edge when available, otherwise the CPU (slower: roughly 5–10 minutes for a 5-minute song).

## Test it
```bash
npx vitest run                 # unit tests
node tests/fixtures/generate.mjs   # audio fixtures with ground truth (needed once for e2e)
node tests/e2e/run.mjs         # end-to-end in headless Chrome (spec 12 = stems on real music, slow on CPU)
NEXUS_SOAK=1 node tests/e2e/soak.mjs   # long-session soak
```

## Docs
- `docs/ARCHITECTURE.md` — module map, contracts, threading, control-id catalog (single source of truth)
- `docs/CHECKLIST.md` — central development checklist
- `docs/COMPATIBILITY.md` — what is implemented / tested in simulation / tested on hardware
- `docs/LIMITATIONS.md` — browser limits and the native plan for each
- `docs/KNOWN_BUGS.md` — open issues
- `docs/hardware/` — controller protocol research (Casio XW-DJ1, Pioneer DDJ, NI, Denon, …)
- `docs/TEST_PLAN.md`, `docs/native/STAGE_B_PLAN.md`
