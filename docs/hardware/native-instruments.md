# Native Instruments Traktor Kontrol (S-series and others)

Status in NEXUS DJ: the **Traktor Kontrol S2 MK3** has a **documented-protocol HID driver
and profile** (`src/controllers/hid/layouts/ni-traktor-s2-mk3.json`,
`src/controllers/profiles/ni-traktor-s2-mk3.json`). The report layout comes from Mixxx's
open-source HID script. **It has not been tested on hardware.** Other NI devices: use the
generic HID driver with learn, or switch the unit to MIDI mode.

| Item | Finding | Source |
|---|---|---|
| Native protocol | Traktor Kontrol S-series controllers speak **HID** (vendor-defined usage page), not MIDI. The S4 MK3 "uses the standard HID protocol for the Buttons, Knobs, Faders and LEDs", extended for its motorised jogs. Its screens use USB bulk transfers. | [3] |
| Drivers | The S4 MK3 is class compliant for audio and HID, so no proprietary driver is needed on Linux, macOS or Windows. It needs its own power supply. | [3] |
| MIDI mode | Supported models (Traktor MX2, X1, S2, S3, S4, S5, S8, D2, F1, Z1, Z2…) can switch to MIDI mode. **Controller Editor** does it automatically, after you close the NI app using the device. The S2 MK3 and S3 instead need **FLX (left) held while connecting** and the latest firmware. Unlisted controllers (e.g. the S4 MK3) cannot switch to MIDI mode. | [1][2] |
| S2 MK3 report layout | Input report 0x01: buttons (bit fields), 4-bit wrapping encoders, 2 jog words (32-bit LE: low 10 bits = tick counter, upper 22 bits = 100 kHz timestamp). Input report 0x02: 12-bit knobs/faders (16-bit LE). Output report 0x80: one byte per LED (Mixxx uses 0x7E on and 0x7C dim). USB IDs 0x17CC:0x1710, usage page 0xFF01, usage 1, interface 3. 600 ticks per revolution (Mixxx's constant). | [4][5] |
| Motorised jogs (S4 MK3) | Partially implemented in Mixxx (beta). Not implemented in NEXUS DJ. | [3] |

## Browser notes
- WebHID can open the S2 MK3's vendor HID interface after the user grants it (`requestHidDevice`). Traktor must not hold the device at the same time.
- Offsets: Mixxx's input offsets include the report-ID byte that hidapi prepends. WebHID's `inputreport.data` excludes it, so our layout uses *Mixxx offset − 1*. Mixxx output offsets also subtract 1 internally.
- The S4 MK3 screens (USB bulk) need WebUSB or libusb. They are out of scope (see LIMITATIONS.md).

## Sources
1. NI Support, *Switching your controller to MIDI mode*: https://support.native-instruments.com/support/solutions/articles/69000880031-native-instruments-switching-your-controller-to-midi-mode
2. NI community thread on S4 MK3 MIDI mode: https://community.native-instruments.com/discussion/9022/why-does-the-s4mk3-still-not-have-midi-mode
3. Mixxx manual, Traktor Kontrol S4 MK3: https://manual.mixxx.org/2.6/de/hardware/controllers/native_instruments_traktor_kontrol_s4_mk3
4. Mixxx S2 MK3 HID script: https://github.com/mixxxdj/mixxx/blob/main/res/controllers/Traktor-Kontrol-S2-MK3-hid-scripts.js
5. Mixxx S2 MK3 device definition: https://github.com/mixxxdj/mixxx/blob/main/res/controllers/Traktor%20Kontrol%20S2%20MK3.hid.xml
6. Mixxx HID packet parser (offset and endianness semantics): https://github.com/mixxxdj/mixxx/blob/main/res/controllers/common-hid-packet-parser.js
