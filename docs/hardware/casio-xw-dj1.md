# Casio TRACKFORMER XW-DJ1

Status in NEXUS DJ: **documented-protocol** profile `builtin.casio-xw-dj1`
(`src/controllers/profiles/casio-xw-dj1.json`), built from Casio's published
MIDI Implementation Chart. **It has not been tested on hardware.** No unit was available.

## Hardware summary
| Item | Finding | Source |
|---|---|---|
| Form factor | All-in-one DJ controller, released 2015. Has a built-in speaker and can run on batteries (6×AA). Connects to iOS through the supplied Lightning/Mini-DIN cable. | [2] |
| Jog | **One** 7-inch aluminium "scratch" platter, recessed into the case. It is not motorised; touch sensing is reported as responsive, with a noticeable release lag. | [2] |
| Deck model | One set of transport/cue/loop/FX buttons plus **DECK A/B select** buttons. The chart shows the same notes sent on MIDI ch 1 (deck A) or ch 2 (deck B), so the unit switches decks internally. | [1] |
| Faders / knobs | Two 45 mm Cross/FX sliders, a FILTER knob, MASTER and HEADPHONE level knobs. There are no line faders, EQs or pitch fader. | [1][2] |
| Other buttons | FX [W]/[FX]/[X], LOOP ×½ / ON-OFF / ×2, CUE 1–3, PLAY/PAUSE, SET, CUE, SYNC, SHIFT, LEFT/RIGHT SCRATCH | [1][3] |
| Audio | Built-in USB audio interface (RCA master out, headphone jack) | [2] |

## Communication protocol
- **USB-MIDI.** The chart gives each message as a 4-byte USB-MIDI event packet: Code Index Number `0x09` = note-on, `0x0B` = control change, followed by the 3 MIDI bytes. This is the class-compliant USB-MIDI packet format [1].
- **MIDI port names:** "Casio MIDI In" / "Casio MIDI Out" on Windows and "Casio XW-DJ1" on macOS [3]. The profile's `namePatterns` match both.
- **Drivers:** macOS needs none. Windows needs Casio's **ASIO driver for audio** [3][4]. Users report the unit as plug-and-play (class compliant) on macOS 13 [5]. We found no statement from Casio that it is USB-MIDI class compliant on Windows. The packet format suggests that it is, but this is **unverified**.
- **No HID mode and no SysEx** are documented.

## Published MIDI implementation (summary of [1])
| Control | Message (deck A / deck B) | Values |
|---|---|---|
| CUE1 / CUE2 / CUE3 | Note 0x29 / 0x28 / 0x27, ch1 / ch2 | 7F on, 00 off |
| PLAY/PAUSE, SET, CUE, SYNC | Note 0x2A, 0x2B, 0x2C, 0x2D | 7F / 00 |
| FX [W] / [FX] / [X] | Note 0x20 / 0x21 / 0x22 | 7F / 00 |
| LOOP ×½ / ON-OFF / ×2 | Note 0x23 / 0x24 / 0x25 | 7F / 00 |
| RIGHT SCRATCH | Note 0x2E ch1 | 7F / 00 |
| JOG PLATTER | **CC 0x10 (deck A) / CC 0x11 (deck B), both on MIDI ch 3** (status B2) | relative, 0x40 centre: 41, 42… CW (faster = larger); 3F, 3E… CCW → `offset-64` |
| JOG TOUCH | Note 0x3B, ch1 / ch2 | 7F / 00 |
| FILTER | CC 19, ch1 / ch2 | 00–7F, 40 centre |
| CROSS FADER | CC 16, ch1 (LEFT SCRATCH on) / ch2 (RIGHT SCRATCH on) | 00–7F |
| FX PARAMETER | CC 20, ch1 / ch2 | 00–7F |
| MASTER / HEADPHONE | CC 17 ch2 / CC 18 ch1 | 00–7F |
| LEDs | Computer → XW-DJ1 uses the same note numbers. 7F = on, 00 = off. | |

### What is and is not accessible
- Every button, the platter (rotation and touch), the filter and the sliders send standard MIDI, so all of them can be mapped and learned.
- LED feedback on the buttons is documented (same notes, 7F/00).
- **Not documented:** a SHIFT message (shifted functions such as *DELETE CUE*, *BACK TO START* and *MATCH KEY* are printed in the chart, but no separate message is listed), the LEFT SCRATCH message, and the DECK A/B buttons. Deck selection is internal to the unit. **Jog resolution (ticks per revolution) is not published.** Use *Calibrate jog* in the app (turn the platter N times; `calibrateJog`).
- The MASTER and HEADPHONE knobs also send CCs. If they also control the analog output level (likely, since the audio interface is built in), mapping them to software volume attenuates twice. The profile maps them, with a comment that says so.
- The extraction of [1] we used gave the RIGHT SCRATCH message under ch 1. The chart page layout is ambiguous. Verify with the MIDI monitor.

## How to verify on real hardware
1. Open the MIDI monitor (`onMessage`). Press each button and confirm the notes and channels above.
2. Turn the platter exactly 5 times with *Calibrate jog*, then store `ticksPerRev`.
3. Check whether SHIFT changes the messages. If it does, add a modifier with MIDI Learn.

## Sources
1. Casio, *XW-DJ1 User's Guide – Tutorial*, "XW-DJ1 MIDI Implementation Chart" (EN-16), viewed at https://www.manualsdir.com/manuals/813277/casio-xw-dj1-tutorial.html?page=18 (index: https://www.manualsdir.com/manuals/813277/casio-xw-dj1-tutorial.html?page=2)
2. Bonedo test, 30 Jul 2015: https://www.bonedo.de/?p=518265
3. Casio, *TRAKTOR PRO 2 setting manual for XW-DJ1*: https://support.casio.com/common/support/download_files/en/008/manuals/XW-DJ1_TRAKTOR_setting_manual_en.pdf (download page: https://support.casio.com/en/support/download.php?cid=008&pid=1079)
4. Casio XW-DJ1 manual (computer connection, ASIO driver on Windows): https://manualmachine.com/casio/xwdj1/1402157-user-manual
5. NI community user report: https://community.native-instruments.com/discussion/comment/128155
6. Not this device, but related: the Casio XW-**J1** Mixxx mapping uses the same jog CC layout (B2 10/11, touch note 3B): https://gist.github.com/samba2/5af83e947297ab99a4745a5be3e13d55
