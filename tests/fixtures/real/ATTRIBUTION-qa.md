# Real-music QA fixtures (attribution)

- `vibe-ace-excerpt.ogg` — first 30 s (stream copy, no re-encode, cover art removed) of
  **"Vibe Ace" by Kevin MacLeod** (incompetech.com), licensed
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) per the librosa example-data registry
  (the file's own tag says CC BY 3.0; both are attribution-only). Source: Free Music Archive, Jazz
  Sampler, via [librosa/data](https://github.com/librosa/data). Used by `tests/e2e/specs/13-real-music.spec.mjs`.

Optional, NOT committed (non-commercial licences): `tests/fixtures/real/qa/` is git-ignored. Put
`choice-drum-bass.ogg` there ("Choice" by admiralbob77, CC BY-NC, from librosa/data
`admiralbob77_-_Choice_-_Drum-bass.hq.ogg`) to run the extra real-vs-real sync test; it is BLOCKED
when the file is absent.
