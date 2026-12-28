# Piezo drum trainer: hardware notes and status

Last updated Dec 26, 2026. Software work is moving to Claude Code; the brief for it is `CLAUDE.md`. This doc is the hardware record.

## Goal
A box that plays a metronome click and timestamps piezo hits against it, usable **away from a computer**. An Android phone is the display and controls. No buttons and no screen on the box.

## Plan
1. **Desktop first:** get the Nano, real piezo and web page working over USB in desktop Chrome, and tune detection there.
2. **Then the phone:** move to the ESP32 over Wi-Fi, with the clamp circuit below.
3. **Then the enclosure.**

## Status
| Piece | State |
|---|---|
| Nano + piezo hit detection (tuning sketch) | Working on the breadboard |
| `drum_trainer.ino` (Nano) + `drum_trainer.html` | Sketch works on the real Nano and piezo, used with the Band Practice app on an Android phone over USB |
| ESP32 version | Not started; circuit designed but not built |
| Enclosure | Later, once the ESP32 version works |

## Boards on hand
- **Phase 2 target: ESP-WROOM-32 dev board.** 3.3 V, dual core, Wi-Fi + Bluetooth. Arduino IDE: "esp32 by Espressif", board "ESP32 Dev Module". Hold BOOT if an upload stalls at "Connecting...".
- **Phase 1, in use now: Nano 3.0 clone.** ATmega328PB, 16 MHz, 5 V, USB-C, FTDI FT232R. Arduino IDE: Arduino Nano, ATmega328P (Old Bootloader). 2 KB RAM, no wireless.
- The original plan named an Arduino Nano ESP32. That's a different board and isn't on hand.

## ESP32 circuit (phase 2, not built yet)
```
piezo + --+-- 100k --+-- GPIO34
          1M         +-- base [Q1] collector -- 3V3
          |          +-- collector [Q2] base -- GND
piezo - --+-- GND

GPIO25 -- 100 to 220 ohm -- click piezo -- GND
```
- Q1 and Q2 are 2N3904s used as clamp diodes (no 1N4148s on hand). Base = anode, collector = cathode, emitter unconnected.
- 2N3904, flat side facing you, legs down: E, B, C.

| | E | B | C |
|---|---|---|---|
| Q1 | nothing | GPIO34 | 3V3 |
| Q2 | nothing | GND | GPIO34 |

- Substitutes: 2N4401, 2N2222, 2N5551, S8050, S9013, S9014, BC337, BC546-BC550 (BC parts have C and E swapped).
- Not suitable: any PNP (2N3906, 2N2907, 2N5401, BC327, BC556-BC559, S8550, S9012, S9015, A1015), BC517, C1815, C945, 2N5088, S9018, MOSFETs.
- Keep the 100k. If the signal is noisy, add 1 nF (102) from GPIO34 to GND.
- **Before connecting GPIO34:** power the board and measure that point to GND. It should be near 0 V. Near 3.3 V means Q1 is wrong.
- GPIO34 is on ADC1, which works with Wi-Fi on. ADC2 pins don't.

## Nano circuit (phase 1, in use)
- Trigger: same piezo, 1M and 100k, into A1, with no clamps. Light taps only.
- Click: D2 through 100 to 220 ohm. Not used with the Band Practice app, which plays the metronome itself.
- A USB-C to USB-C cable from the phone powers it and carries data.
- Uploads from the Mac failed with sync errors on Dec 26 (bytes lost at the bootloader's 57600 baud); the sketch's own 115200 link was clean. Try another cable or port first.

## Piezo and pad
- Brass ring / black wire = GND. Silver center / red wire = signal.
- The trigger piezo is still in its plastic case with one side removed; the disc couldn't be taken out.
- **Solder the leads.** Unsoldered, the input read a constant 1023.
- **The pad must press on the sensor at all times.** A loose pad gave five hits per tap; held firmly it gave one. The thin mouse pad was a suspected source of bounce.
- Bare 27 mm or 35 mm discs would be a better long-term trigger.
- Click volume: small piezos are loudest at their resonant pitch, usually 2 to 5 kHz. A longer click and keeping the case on also help. The best pitch found wasn't recorded.

## What tuning showed (Nano, 10-bit readings)
- Extra hits came at about 80, 172, 252 and 341 ms after the tap.
- After the fixes, taps were clean, one line each, with peaks around 147 to 171.
- Offsets agreed with the gaps between hits to about 0.1 ms, so the timing is consistent.
- Fixed sensor delay hasn't been measured. To check: hold the click piezo against the pad, let the click trigger hits, and read the steady offset.
- Values won't carry over to the ESP32 (12-bit, 3.3 V). Retune there.

## Resistor color codes (5-band, 1%)
- 1M: brown black black yellow brown
- 100k: brown black black orange brown
- 220: red red black black brown
- 100: brown black black black brown

## Enclosure notes
- Keep the trigger in a separate pad on a cable with a jack, so the click doesn't set it off.
- Build in steady pressure between pad and sensor, adjustable with screws or plug thickness.
- Sound hole over the click piezo; keep the USB port reachable for power and uploads.
- Power from a phone charger or USB power bank.
- The ESP32 board is bigger than a Nano. Leave room if a speaker and amp are likely.

## Later options
- Louder click: MAX98357A I2S amp and small speaker, or a PAM8403 board with a salvaged speaker.
- Merge the page into the browser-based metronome app.
