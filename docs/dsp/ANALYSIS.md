# DSP: track analysis and effects

Owner: the DSP agent. The code lives in `src/dsp/**` and the tests in `tests/unit/dsp/**`.
Public entry: `src/dsp/index.ts`.

## Public API
| Export | Purpose |
|---|---|
| `createAnalyzer(opts?)` → `AnalyzerPool` (`IAnalyzer`) | Worker pool for `analyze()`, `waveform()`, `cancel()`, `dispose()` |
| `ANALYSIS_VERSION` (=1) | Stored in `AnalysisResult.version`. Bump it to force re-analysis |
| `analyzePcm(pcm, opts)` | Synchronous full analysis. Runs in a worker or in Node. Also returns `details` (tuning, downbeat confidence, timings) |
| `computeWaveform`, `waveformCurve(Inverse)` | Waveform summary and its 0..255 curve |
| `formatKey`, `parseKey`, `isKeyCompatible`, `transposeKey`, `camelot`, `rateToSemitones` | Key notation helpers |
| `beatTime`, `beatIndexAt`, `gridBeats`, `roundBpm` | Helpers for reading a `BeatGrid` |
| `fxFactory`, `FX_DESCRIPTORS` | `FxFactory` from `src/core/fx-contract.ts` |

`AnalyzerOptions` fields:
- `poolSize` (default `min(2, hardwareConcurrency − 1)`, at least 1)
- `transferPcm` (default `false`: the PCM is copied because the deck still uses it; PCM backed by a SharedArrayBuffer is never copied)
- `burstWorker` / `burstIdleMs`
- `referenceLufs`, `silenceThresholdDb`, `pointsPerSecond`
- `createWorker` (lets tests inject a worker. In Node there is an in-thread `InlineWorker` fallback)

## Worker pool
- The pool creates workers lazily with `new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' })`.
- **Priority:** `waveform()` jobs go ahead of queued `analyze()` jobs. If every pool worker is busy, one extra *burst* worker serves waveform jobs. It is terminated after 15 s idle. The deck therefore gets its waveform while a full analysis is still running.
- **Progress** is reported per stage: `waveform → tempo → key → loudness → phrase → done`. Updates come at most every 1 % per stage.
- **Cancel:** a queued job is removed. A running job's worker is terminated and replaced, because the synchronous DSP cannot be interrupted. Either way the promise rejects with `AnalysisCancelledError`.
- **Transfer:** each channel is copied once, and identical channel arrays (dual mono) share one copy. The copy is *transferred*, not structured-cloned. Results transfer back the waveform `Uint8Array`s.
- **Measured in headless Chrome 4-core** (Vite dev, 6-min stereo 44.1 kHz, waveform + analysis requested together): the waveform was ready after 650 ms and the full analysis after 3.6 s.

## Algorithms
The tempo and key stages run on a mono mix decimated to about 11 kHz. Decimation uses an 8th-order Butterworth anti-alias filter at 0.8 × the new Nyquist (`decimateMix`). Loudness, peak, silence and the waveform use the original PCM.

**Waveform:** 150 points per second.
- `peak` is the maximum |sample| over all channels.
- `rms` is the RMS over all channels.
- `low`, `mid` and `high` are √2·RMS of the mono sum through Linkwitz-Riley 4th-order crossovers at 250 Hz and 4 kHz. The √2 makes a full-scale sine inside one band read 255.
- Every array goes through the same perceptual curve, `255·√amplitude`.

**Onset strength:**
1. STFT with a Hann window of 512 samples (46 ms) and a hop of 64 samples (5.8 ms, 172 frames/s). Frames are centred.
2. Compress the magnitude as `log(1 + γ|X|)`.
3. Take the half-wave rectified spectral flux.
4. Subtract a 0.25 s moving average, rectify again and scale to unit standard deviation.

**Tempo:**
1. Compute the autocorrelation of the envelope with an FFT.
2. Score every candidate on a 0.05 BPM grid with a comb filter bank (lags k·L, k = 1..4) inside `bpmRange` (default 70–180).
3. Weight the scores with a log-Gaussian prior centred on 120 BPM (σ = 1 octave), then refine the peak with parabolic interpolation.
4. Resolve octave errors from the off-beat-to-on-beat pulse ratio, measured with a local phase every 16 beats. A ratio above 0.6 doubles the tempo when 2× is in range. Strong even/odd alternation above 160 BPM halves it.

**Beats and grid:**
1. Ellis (2007) dynamic-programming beat tracker with tightness 100. Each beat is snapped to the local onset peak with sub-frame interpolation.
2. Give the beats integer indices from their intervals and fit a weighted least-squares line `t = a + i·T`. Beats below 30 % of the median strength are ignored.
3. **Drift:** split the fit recursively, but only while the smoothed residual (8-beat mean) exceeds 15 ms *and* the two-line fit removes at least 60 % of the squared error. Each segment needs at least 32 beats, and there are at most 16 segments. A steady track therefore always gets one anchor.
4. Reject outliers within each segment.
5. With one anchor, round the BPM (to 0.01, or to the integer if within 0.03) and re-fit the phase for the rounded tempo by circular mean. With several anchors, each BPM is rounded to 0.01.
6. **Phase alignment:** fold a high-resolution attack function (log energy, hop 1.5 ms) over every grid beat within ±20 ms. Shift the grid to the strongest common attack, found with parabolic interpolation. The first anchor is the first grid beat at or after 0 s, with beatIndex 0.

**Downbeat:** each grid beat gets three features, z-normalised over the track:
- log energy below 150 Hz in the 100 ms after the beat (kick or bass accent);
- harmonic change (1 − cosine of the chroma after the beat versus the chroma half a bar before it);
- full-band onset strength.

The bar phase with the highest mean of `low + harmonic + 0.5·onset` becomes `downbeatPhase`. `beatsPerBar` is always 4.

**BPM confidence:** `0.6·regularity + 0.4·comb salience`.
- regularity is the share of strong beats within ±8 % of a period from the grid;
- salience is (best − median)/best of the comb scores;
- the result is multiplied by 0.3 when fewer than 8 beats are found.

**Key:**
1. STFT with frames of about 0.74 s and 50 % hop.
2. Pick spectral peaks between 55 Hz and 2 kHz that are above −50 dB relative to the frame maximum. Refine each peak's frequency with parabolic interpolation on the log magnitude.
3. **Tuning** is the magnitude-weighted circular mean of each peak's deviation from 12-TET at A440.
4. Each peak adds `√mag·cos²(π·d)` to its tuned pitch class. Every frame is max-normalised, and frames more than 60 dB below the loudest frame are skipped.
5. Correlate the chroma (Pearson) with all 24 rotations of the Krumhansl-Kessler and Temperley profiles and average the two (`keyProfile: 'combined'`, the default).
6. Confidence is `0.5·max(0, r₁) + 0.5·min(1, (r₁ − r₂)/0.1)`. When r₁ < 0.2 or the chroma is flat, the key is `null`.

**Key notation:**
- Camelot: C major = 8B, A minor = 8A.
- Open Key: C major = 1d, A minor = 1m.
- Musical: DJ spellings (Db, Eb, F#, Ab, Bb; minor keys C#m, Ebm, G#m, Bbm).
- `isKeyCompatible` accepts the same key, ±1 on the Camelot wheel with the same letter, and the relative key (same number).

**Loudness:** ITU-R BS.1770-4.
1. K-weighting: a high-shelf plus the RLB high-pass. The coefficients are re-derived for any sample rate (libebur128 prototype); at 48 kHz they match the standard's table to 1e-9 (tested).
2. 400 ms blocks with 75 % overlap.
3. Absolute gate at −70 LUFS, then a relative gate 10 LU below the mean of the blocks that passed the absolute gate.
4. L/R weights are 1. A **mono file counts as dual mono** (weight 2), because the deck plays it on both sides.

Other values from this stage:
- `peakDb` is the sample peak. True-peak oversampling is not used.
- `autoGainDb` is `ref − LUFS` (ref = −14 by default), clamped to ±18 dB, and 0 for silence.
- The floors are −70 LUFS and −120 dBFS, never −Infinity, so the results stay JSON-safe.

**Silence:** `silence.startSec` is when the sample peak first exceeds −60 dBFS and `silence.endSec` is when it last does. Both are rounded outward to 10 ms. A fully silent file gives 0/0.

**Energy and phrases:**
- Bar energy is `0.7 ×` the K-weighted bar loudness plus `0.3 ×` the mean onset strength. The loudness part is normalised to the range from the track's 95th percentile − 18 dB up to that percentile; the onset part is normalised to its 95th percentile.
- Bars are grouped into 8-bar blocks from the first downbeat. A boundary is placed where the mean energy of neighbouring blocks differs by ≥ 0.12. Each run without a boundary is cut into 32/16/8-bar phrases.
- Labels (heuristic):
  - `drop`: energy ≥ 0.5 and within 0.1 of the loudest phrase;
  - `intro` / `outro`: the first / last phrase when it is not a drop;
  - `build`: a phrase before a drop whose energy is rising;
  - `break`: a phrase after a drop;
  - `verse`: anything else.
- Track `energy` = `0.5·loudness((LUFS + 30)/24) + 0.3·onset density (strong onsets/s ÷ 8) + 0.2·brightness`.
- Below 0.15 BPM confidence a single `unknown` phrase is returned.

**Performance:** every IIR hot loop flushes subnormal states. Digital silence otherwise made the K-weighting loop about 6× slower in Chrome.

## Accuracy (synthetic test signals, `npx vitest run tests/unit/dsp`: 102 tests, all passing)
| Test | Result |
|---|---|
| Tempo at 90/120/128/140/174 BPM × {kick, click, kick + swung 16th hats, kick + 8th hats + snare}, 45 s (20 cases) | 20/20 exact BPM. Every beat of the track within ±10 ms; the measured maximum error was 0.5–1.3 ms. Confidence > 0.8 |
| Non-integer 93.4 / 127.35 / 171.8 BPM | within ±0.02 BPM (measured: exact to 0.01), beats ±10 ms |
| Downbeat, accented beat 1 at each of the 4 bar phases | 4/4 |
| Tempo step 128 → 132 BPM at 60 s | 2 anchors, 128 and 132, all beats within ±10 ms (measured 0.7 ms) |
| Gradual drift 120 → 126 BPM over 3 min | several anchors, all beats within ±25 ms (measured 17.5 ms) |
| Key: 12 major keys × {I-IV-V-I, I-vi-IV-V, tonic triad}; 12 minor keys × {i-iv-V-i, tonic triad}. Chords have 6 harmonics plus a bass note, detuned +20/−15 cents | 60/60 |
| Key: aeolian i-VI-III-VII (for example Am F C G) | 0/12 exact. The relative major is always chosen. This progression has exactly the pitch content of its relative major, so the test only asserts the Camelot number. Relative keys are treated as mix-compatible anyway |
| Tuning estimate | +20 c → about 19.1–19.6 c; ±30 c within 5 c |
| LUFS of a 1 kHz sine with −20 dBFS peak | stereo: expected −20.00, measured −19.99. L only: expected −23.01, measured −23.00. The same holds at 44.1 and 48 kHz |
| Gating (5 s loud, 5 s at −60 dBFS, 5 s silence) | −20.13 LUFS, as computed for the 3 transition blocks |
| Waveform bands | 60 Hz → low (> 200/255) with mid < 35 % and high < 10; 8 kHz → high; 1 kHz → mid |
| Full pipeline (synthetic 128 BPM song in A minor) | BPM, grid phase, downbeat, key, silence, intro → drop phrase at bar 32 (±1 beat) |

**Where the expected −20.00 LUFS comes from:**
- A sine with peak A has mean square A²/2.
- BS.1770 gives `L = −0.691 + 10·log10(Σ Gᵢ·zᵢ)`.
- The K-filter gain at 1 kHz is +0.691 dB, which cancels the −0.691 offset.
- One channel: `20·log10(0.1) − 3.01 = −23.01` LUFS.
- Both channels: the powers add (+3.01 dB), so −20.00 LUFS.

**Performance** (6-minute stereo 44.1 kHz synthetic track):
- Node 22: 2.1–2.7 s alone; 3.6 s while other test files ran in parallel.
- Headless Chrome, single thread: 2.4 s. Stages: waveform 0.45 s, decimation 0.3 s, tempo 0.85 s, key 0.3 s, loudness 0.45 s.

## Effects (`fxFactory`)
Every instance has a stereo input and a stereo output carrying 100 % wet signal.
- Parameters are clamped to the descriptor range.
- AudioParams are de-zippered with `setTargetAtTime`: τ = 20 ms, or 50 ms for delay times.
- Beat-synced time is `secondsPerBeat × beats`, clamped to the delay buffer (8 s; roll 16 s).
- Changing a parameter never creates nodes (tested).

| Type | Implementation |
|---|---|
| echo | DelayNode with a feedback loop through a tone low-pass |
| delay | clean L/R delays; `spread` makes R up to 25 % longer |
| pingpong | mono sum → L delay → R delay → feedback; `width` |
| reverb | ConvolverNode with a generated IR (decorrelated noise, RT60 0.4–8 s, brightness glides down over time, early reflections) plus pre-delay and damping. Size changes regenerate the IR into the idle convolver and crossfade |
| flanger / phaser / chorus | LFO-modulated DelayNode / 6 all-pass stages / 3 voices. The flanger and phaser LFO period is beats × beat |
| hpf / lpf | two biquads (24 dB/oct) with resonance on the second |
| distortion | drive gain → tanh WaveShaper with `oversample='4x'` → level compensation → tone |
| noise | looped stereo white noise plus the input through a sweepable LP/HP ("colour"). The noise fades in only while active |
| bitcrush | worklet: fractional sample-and-hold and continuous bit depth, both smoothed |
| roll | worklet: records beats × beat from activation (live during the first pass), then repeats with 4 ms seam fades; optional decay |
| trans | worklet: square gate with phase reset on activation; duty and edge smoothing |
| brake | worklet: ring buffer, then a read head whose rate falls from 1 to 0 over beats × beat (shape `curve`) |
| echoFreeze | echo; while active the input closes (5 ms), feedback goes to 1 and tone opens fully, so the buffer loops |
| spiral | worklet: echo whose feedback passes a two-tap granular pitch shifter (+`pitch` semitones per repeat) |

**Worklets:**
- One module, `fx.worklet.ts`, is bundled with `?worker&url` and loaded by `prepare(ctx)`, once per context.
- `create()` of a worklet type before `prepare` has resolved throws an error.
- Processors use k-rate AudioParams only, with no port traffic per quantum.
- All buffers are allocated in constructors. `process()` does not allocate, await or log.
- The DSP cores (`fx/cores.ts`) are plain classes, unit-tested in Node.

**Verified in headless Chrome:** all 17 types render in an OfflineAudioContext. A 220 Hz sawtooth input produced finite, non-silent output for every type.

## Limitations
- The tests use synthetic signals only. Accuracy on real, commercially mixed music has **not** been measured: there is no labelled audio set in the repo. Expect lower downbeat and phrase accuracy on real tracks; these are heuristics.
- Key detection uses a profile method. It cannot separate modal or relative-key ambiguity, and there is no key-change detection (one key per track).
- `beatsPerBar` is fixed at 4. Tempo detection assumes a perceivable pulse. Rubato or ambient material gets low confidence and a nominal grid.
- Phrase labels are coarse energy heuristics.
- Loudness uses sample peak, not true peak. Channels beyond 2 are weighted 1, so surround channel weights are not applied.
- FX:
  - `trans` and `roll` start their phase at activation, because `FxInstance.setTiming` has no beat-phase reference (see INTERFACE_REQUESTS).
  - A roll can be shortened while held but not lengthened beyond what was captured.
  - Flanger and phaser output include the dry component internally, because the effect *is* the interference.
