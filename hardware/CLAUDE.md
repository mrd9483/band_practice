# Piezo drum trainer

A box plays a metronome click and timestamps piezo hits against it. There are no buttons or screen on the box; a web page is the display and controls.

**Two phases, in this order:**
1. **Desktop:** the Nano on USB, with the page in desktop Chrome over Web Serial. The Nano is already wired to the real piezo.
2. **Phone:** an ESP32 that serves the page over Wi-Fi, so I can practice away from the computer with my Android phone (Chrome).

Work on phase 1 only until I say to move on.

## Files
- `drum_trainer.ino`: Nano firmware. Starting point for phase 1, and the reference for detection logic and protocol in phase 2.
- `drum_trainer.html`: standalone page using Web Serial. Starting point for the page in both phases.

The sketch runs on the real Nano and piezo, tried with the Drum Practice app on an Android phone over USB (December 26, 2026).

## Phase 1 hardware: Nano
Classic Nano 3.0 clone: ATmega328PB, 16 MHz, 5 V, 2 KB RAM, FTDI FT232R USB (0403:6001). Board `arduino:avr:nano:cpu=atmega328old` (old bootloader). I'm on a Mac.

| Function | Pin | Notes |
|---|---|---|
| Trigger piezo | A1 | 100k in series, 1M across the piezo, no clamps, light taps only |
| Click piezo | D2 | Passive piezo through 100 to 220 ohm |

- Click scheduling uses Timer1; `tone()` uses Timer2. Keep them separate.
- Settings are saved in EEPROM. If the settings struct changes, change its magic number.
- Opening the port resets the Nano, so wait for its `S` line before sending commands.
- Only one program can use the port. Disconnect the page before uploading.
- Sessions save in the browser, with CSV export.

## Phase 2 hardware: ESP32
ESP-WROOM-32 dev board, Arduino core "esp32 by Espressif", board "ESP32 Dev Module" (`esp32:esp32:esp32`).

| Function | Pin | Notes |
|---|---|---|
| Trigger piezo | GPIO34 (ADC1) | 100k in series, 1M across the piezo, clamped to 3V3 and GND by two 2N3904s |
| Click piezo | GPIO25 | Passive piezo through 100 to 220 ohm |

The box:
- hosts its own password-protected Wi-Fi network
- serves the page itself, with no internet and no CDN files
- streams hits, clicks and signal level over a WebSocket
- saves sessions to LittleFS, so nothing is lost if the phone locks or disconnects

## Rules
- The board owns the clock. It plays the click and timestamps the hits. The page never plays its own click. This is for the standalone page: with the Drum Practice app, the app plays the metronome, the box's click stays off, and the box still timestamps the hits.
- Schedule each click from the previous scheduled time, never with `delay()`, so tempo can't drift.
- Keep serial, network and storage work from delaying hit detection.
- ESP32: keep click timing and hit detection on one core and Wi-Fi on the other. Never write flash or send network data from the hit detection path. Queue it.
- Timestamp a hit when it crosses the threshold, not at its peak.
- Bounce filter: after a hit, the threshold jumps to a percentage of that hit's peak and fades back to normal over a set time.
- Store hits, not audio: about 8 bytes each.
- The page is standalone: one HTML file, no framework, no build step.
- Keep the connection behind a small interface (connect, send, onLine), separate from the UI code, so it can switch from Web Serial to a WebSocket in phase 2, and move into my metronome web app later.

## Protocol (both phases)
Box to page:
- `S,version,threshold,scan,lockout,fade,percent,bpm,beats,clickHz,accentHz,clickMs,accentMs,ref,running`
- `H,time_us,peak,beat,offset_us` (negative = early; beat is -1 when stopped)
- `C,beat` on each click, counted from 0
- `E,level` highest reading in each 5 ms, when streaming is on

Page to box: a letter, then a number if needed. The full list is at the top of `drum_trainer.ino`. `ref` selects an ATmega voltage reference that the ESP32 doesn't have, so change it in phase 2. If the protocol changes, update both sides and bump the version.

## Phase 2 gotchas
- Readings are 12-bit (0 to 4095) on the ESP32 and were 10-bit on the Nano. Slider ranges and default thresholds need to change.
- The ESP32 ADC is noisy and reads 0 for very small voltages. Check soft hits.
- The LEDC (tone) API differs between Arduino core 2.x and 3.x.
- A page served over plain http isn't a secure context, so the Screen Wake Lock API won't work. Sessions must keep recording if the screen turns off.
- Android may switch away from a Wi-Fi network with no internet. The page should reconnect and catch up on missed hits.

## Page
- Desktop layout first. Keep it usable at phone width, since phase 2 uses it on a phone
- Tempo, beats per bar, start/stop, 1-bar count-in
- Last offset shown large; early/late chart; average, spread, tempo played, notes missed
- Quarter, 8th, triplet and 16th grids
- Tuning view: live signal with the current threshold drawn over it, controls for every setting, noise measurement
- Saved sessions: list, view, delete, CSV export

## Testing
- Compile with `arduino-cli` after every firmware change.
- Include a simulated hit source, so the page can be tested without the piezo.
- Ask before uploading to the board.
- Say plainly what was only tested in simulation.

## Milestones
Stop after each one so I can try it.

**Phase 1: desktop, Nano over USB**
1. Get the existing sketch and page working with my real piezo in desktop Chrome. Fix what breaks. No new features yet.
2. Tune detection with me, then improve the page based on real use.

**Phase 2: phone, ESP32 over Wi-Fi**

3. Host the network, serve the page to my phone, play the click, and stream simulated hits. Don't read the piezo yet.
4. Read the real piezo and tune it from the phone.
5. Save sessions on the box, with reconnect and catch-up.

Hardware questions (wiring, parts, enclosure) are being handled in a separate chat. Flag them instead of redesigning the circuit.
