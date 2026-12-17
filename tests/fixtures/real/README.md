# Real-music fixtures

Used by the stem-separation e2e test (`tests/e2e/specs/12-stems.spec.mjs`), which needs real
recorded music (synthetic tones say nothing about an AI separator).

- `lets-go-fishin-excerpt.ogg` — 30 s excerpt (from 0:02) of **"Let's Go Fishin'" by Karissa Hobbs**,
  licensed [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). Source: Free Music Archive,
  via the [librosa example data](https://github.com/librosa/data). The intro (first ~8 s of the
  excerpt) is instrumental; vocals come in after it.

Licence note (2026-12-16): the librosa data registry lists the full "Let's Go Fishin'" recording as
**CC BY-NC-SA 4.0**, while the file's own text says CC BY 3.0. The excerpt is used only as a test
fixture; check the licence before redistributing it outside this repository.
