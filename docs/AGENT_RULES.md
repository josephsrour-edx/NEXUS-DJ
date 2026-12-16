# Rules for every NEXUS DJ agent

1. Read `docs/ARCHITECTURE.md`, `src/core/types.ts`, `src/core/fx-contract.ts`, `src/core/controls.ts`, `src/app/context.ts` first.
2. Only write inside the directories you own (plus your own `tests/unit/<module>/` and `docs/<module>/` files). Other agents are writing the other directories **at the same time** in this same working tree. Never edit, format, move or delete their files. Never run `git` commands that change state (no commit/checkout/reset/stash).
3. Do not modify `src/core/*` or `src/app/context.ts`. If a contract is insufficient, implement a workaround in your module and append a short request to `docs/INTERFACE_REQUESTS.md` (append only).
4. No new npm dependencies unless your brief explicitly allows one. Never run `npm install`/`npm i` otherwise (shared node_modules).
5. Type-check with `npx tsc -p tsconfig.json 2>&1 | grep '^src/<yourdir>\|^tests/unit/<yourdir>'` — errors in other agents' in-progress directories are not yours; ignore them. Run your unit tests with `npx vitest run tests/unit/<yourdir>`.
6. Real implementations only: no buttons that do nothing, no fake waveform data, no placeholder DSP, no hardcoded controller mappings in code (mappings are data/profiles). If something is impossible in a browser, implement what is possible, then document the limit and the native plan in `docs/<module>/LIMITATIONS.md`.
7. Audio thread rule: nothing allocates, awaits, locks, or logs inside `AudioWorkletProcessor.process()`.
8. Keep files focused (< ~600 lines each). Export your public API from `src/<module>/index.ts`.
9. Write unit tests for logic that can run in Node (DSP algorithms, mapping engine, parsers, DB with `fake-indexeddb`). Be honest: never claim hardware support or test results you do not have evidence for.
10. Finish with a report (≤ 400 words): files created, public API, what is tested and passing (with numbers), known gaps/bugs, and any interface requests.
