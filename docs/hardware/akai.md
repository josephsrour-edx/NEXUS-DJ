# Akai Professional (focus: AMX / AFX)

Status in NEXUS DJ: no built-in profile. Use Generic MIDI with MIDI Learn.

| Item | Finding | Source |
|---|---|---|
| Protocol | MIDI. Community mappings exist for djay, Traktor and VirtualDJ. | [1][2][3] |
| Touch-sensing knobs | The AMX EQ knobs have a touch function that sends **two different CC messages** (one on touch before turning, another on quick release). This can look like value jumps if both are mapped to the same function. | [1] |
| Serato integration | AFX performance pad modes are driven by Serato's integration and can't be changed in firmware, so custom pad mapping is limited outside Serato. | [1] |
| Class compliance / drivers | Not stated in the sources we checked. Unknown. | |

Tip: during learn, a touch-knob shows up as two CC sources. The learn capture switches to the
latest one, so turn (don't just touch) the knob before you assign it.

Sources
1. Algoriddim community, AKAI AMX + AFX MIDI mapping: https://community.algoriddim.com/t/akai-amx-afx-midi-mapping-support/28259
2. DJ TechTools Maps, Akai AMX Traktor mapping: https://maps.djtechtools.com/mappings/4397
3. VirtualDJ hardware manual, Akai AMX: https://cn.virtualdj.com/manuals/hardware/akai/amx/installation.html
