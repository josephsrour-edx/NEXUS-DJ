# Denon DJ (focus: MC7000)

Status in NEXUS DJ: no built-in profile. Use Generic MIDI with MIDI Learn.

| Item | Finding | Source |
|---|---|---|
| Protocol | MIDI (Mixxx maps it as a MIDI controller with a script) | [1] |
| Drivers | macOS: none needed. Windows: install Denon's driver. Linux: supported out of the box from kernel 5.6. | [1] |
| USB | **Two USB ports, each a separate audio interface**, for two DJs | [1] |
| Decks | The DECK buttons switch the left side between decks 1/3 and the right side between 2/4 | [1] |
| Jog | Touch-sensitive platters with an LED ring (Mixxx drives a 33⅓ rpm chase in vinyl mode). The jog encoding/resolution is not given on that page. | [1] |
| Docs | Denon publishes a "Hardware Settings Mode Specification" (linked from the Mixxx page). A MIDI map is also documented by MADRIX. | [1][2] |

In NEXUS DJ, map the deck toggles with `ModifierDef.deckRemap` ({1:3} / {2:4}, toggle mode)
or start from the template `builtin.template-2deck-4deck`.

Sources
1. Mixxx manual, Denon MC7000: https://manual.mixxx.org/2.5/fr/hardware/controllers/denon_mc7000
2. MADRIX, Denon DJ MC7000 MIDI map: https://help.madrix.com/m5/html/madrix/hidd_denon_dj_mc7000.html
3. Engine DJ community, MIDI implementation documentation request: https://community.enginedj.com/t/midi-implementation-documentation/3300
