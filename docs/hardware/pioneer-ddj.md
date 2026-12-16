# Pioneer DJ / AlphaTheta DDJ series (focus: DDJ-1000)

Status in NEXUS DJ: **no built-in profile.** Pioneer publishes a "List of MIDI Messages"
for each DDJ model. The DDJ-1000 list could not be downloaded from this environment
(pioneerdj.com was blocked here), and we do not transcribe data we have not read.
Use the Generic MIDI profile with MIDI Learn. The learn heuristics detect the
DDJ jog's relative encoding automatically.

## DDJ-1000
| Item | Finding | Source |
|---|---|---|
| Protocol to non-rekordbox software | **MIDI.** You must switch the unit to "other software" in its utility settings and power-cycle it when you change DJ software. | [1][2] |
| Message list | Pioneer publishes a "List of MIDI Messages" on its site. The manual only gives the root URL. | [2] |
| Drivers | "Dedicated driver software is required for outputting audio signals from a computer" (macOS 10.10–10.13, Windows 7–10 listed at launch). | [2] |
| Jog screens | Basic data over MIDI. Full data (waveform, tempo range, art) over **HID** (VirtualDJ uses it). The DDJ-1000SRT jog screen is HID-only. | [3][4] |
| Mixer / FX quirks in MIDI mode | Only BeatFX on master works, and only for analog sources. The firmware reports the deck-select state as ch 3/4 regardless of the active deck. Mixer controls are sent on both USB ports. An undocumented "PC APP Connect" message (ch 16 note A-1) makes the unit dump its fader positions. | [3] |
| Pad LEDs | Values: 0/63 = off, 1 = blue, 17 = green, 41 = red, 64 = white, >65 = mode default | [4] |
| Exclusive use | "Don't run multiple DJ programs on the computer at the same time." | [1] |

## DDJ series in general
- Within a family, MIDI codes are mostly shared. Families: Serato (S/R models), rekordbox-only (DDJ-1000, DDJ-800) and XDJ. Rekordbox-only models use mixer ch 1–4, effects ch 5, browser ch 7, pads ch 8/10/12/14 and shifted pads ch 9/11/13/15 [4].
- Pioneer DDJ MIDI lists are published per model, for example the DDJ-SB, DDJ-SR, DDJ-RX, DDJ-SB3 and XDJ-RX lists [5].

## What NEXUS DJ can do in the browser
- All MIDI controls can be learned, with LED feedback through the same note/CC.
- The NEXUS **`init message` mechanism** can send the "PC APP Connect" message (ch 16 note "A-1" = note number 9 per [3]; unverified, including whether it is sent to or by the unit) so the unit reports its fader positions on connect. Add it to `initMessages` after you verify it with the monitor.
- The HID jog-screen protocol is not publicly documented, so it is **not implemented.**

## Sources
1. AlphaTheta Help Center, *DDJ-1000 MIDI-Compatible Software*: https://support.pioneerdj.com/hc/en-us/articles/4404624474777-DDJ-1000-MIDI-Compatible-Software
2. DDJ-1000 Operating Instructions (online), p. 31: https://docs.pioneerdj.com/Manuals/DDJ_1000_DRI1516A_manual/?Page=31
3. Mixxx wiki, DDJ-1000: https://github.com/mixxxdj/mixxx/wiki/ddj-1000
4. Mixxx wiki, Pioneer DDJ controllers: https://github.com/mixxxdj/mixxx/wiki/Pioneer-Ddj-Controllers
5. Example published lists: https://www.pioneerdj.com/-/media/pioneerdj/software-info/controller/ddj-sr/ddj-sr_list_of_midi_messages_e.pdf, https://www.pioneerdj.com/-/media/pioneerdj/software-info/controller/ddj-sb3/ddj-sb3_midi_message_list_e2.pdf
