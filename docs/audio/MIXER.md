# Mixer signal path: design decisions

Channel strip: `input → trim → isolator EQ → colour filter → pre-fader FX insert → [PFL → cue bus] / [fader → crossfader → post-fader insert → master sum]`.

## Channel meters are PRE-fader
`MixerMeters.channels[k]` is tapped after trim, EQ, colour filter and the pre-fader insert, **before** the channel fader and crossfader. This matches the channel level indicators of the Pioneer DJM / DDJ-1000 class of mixers (and Allen & Heath Xone): the DJ sets gain with trim while the fader is down or while cueing the next track, so the meter must show the signal regardless of fader position. A paused deck reads 0 (the player outputs true silence when stopped).

The master, booth and phones meters are post-volume. To check that a fader closes a channel, look at the master meter or the output audio, not the channel meter.

QA: e2e `06` "channel meter goes silent at fader 0" assumes post-fader metering (TEST_PLAN ambiguity #4). With pre-fader metering, the right check for that test is the master meter (already covered by "fader at 0 silences the channel in the master output") or "the channel meter is unchanged when the fader moves".

## Isolator EQ
- 3 bands with Linkwitz-Riley **8th-order** crossovers (48 dB/oct) at **300 Hz** and **4 kHz**: low = LP8(300)·AP4(4k), mid = HP8(300)·LP8(4k), high = HP8(300)·HP8(4k). The bands sum to an all-pass, so the response is magnitude-flat.
- Kill = band gain exactly 0 (−∞ on that band path). Measured offline on `drums_128.wav` with the e2e bands (low 30–180 Hz, mid 0.5–2.5 kHz, high 6–16 kHz): kill removes 58 / 47 / 46 dB, and the other bands change by less than 0.1 dB. The old LR4 design at 250 Hz / 2.5 kHz managed only 15 dB on the mid band, because the high crossover sat on the band edge and the 24 dB/oct slope let the low band leak through.
- Knob law: −1 = kill, 0 = flat, +1 = +6 dB.

## Transparent when neutral
When all EQ knobs are centred (within ±0.005, which is ±0.03 dB) with no kills, and the colour filter is off, the strip runs through a dry wire instead of the filters. The LR8 all-pass sum, and the 10 Hz high-pass that used to sit in the filter stage, phase-shift low frequencies, smear any sample-accurate discontinuity (cue starts, loop seams) over hundreds of samples, and pass a ringing DC tail. Switching between the dry path and the EQ path cross-fades over about 12 ms (τ). While that fade runs, frequencies near the crossovers can dip briefly, because the dry and all-pass signals are out of phase there.

## Player output
- A deck whose playhead is not moving (paused, stopped, or a platter held still) fades its output to true silence within 3 ms. Before this change it held the DC value of the sample under the playhead. The output reopens with no fade-in, so the first sample of a start is the cue frame.
- The loop wrap de-click cross-fade is 4 frames, so the seam stays within one sample of the loop point. Seeks and hot-cue jumps while playing still cross-fade over 128 frames (one render quantum).
